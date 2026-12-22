import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import type { Principal } from '@libs/auth';
import {
  AppError,
  InjectJob,
  Paginated,
  RateLimitService,
  REDIS,
} from '@libs/common';
import type { JobProducer } from '@libs/common';
import { communityJobs, sitePaths } from '@libs/community';
import type { NotificationFanoutJob } from '@libs/community';
import {
  CONTEST_EVENTS_CHANNEL,
  contestPhase,
  isLabelShaped,
  orderedProblems,
  problemLabel,
} from '@libs/contests';
import type { ContestEvent } from '@libs/contests';
import { publishEvent } from '@libs/judging';
import { uuidStr } from '@libs/database';
import { renderMarkdown, RenderLimitError } from '@libs/render';
import type { ProblemLinks } from '@libs/render';
import { ProblemsRepository } from '../../problems/core/problems.repository';
import { AnnouncementsRepository } from './announcements.repository';
import { ContestViewerService } from '../core/contest-viewer.service';
import type { ContestDocument } from '../core/contests.repository';
import type {
  AnnouncementListQueryDto,
  CreateAnnouncementDto,
} from './dto/announcement.dto';
import { AnnouncementResponse } from './dto/announcement.response';
import {
  ANNOUNCEMENT_PUSH_LIMIT,
  ANNOUNCEMENT_PUSH_WINDOW_SECONDS,
} from '../core/rate-limits';

@Injectable()
export class ContestAnnouncementsService {
  private readonly logger = new Logger(ContestAnnouncementsService.name);

  constructor(
    private readonly viewers: ContestViewerService,
    private readonly announcements: AnnouncementsRepository,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly rateLimit: RateLimitService,
    private readonly problems: ProblemsRepository,
    @InjectJob(communityJobs.notificationFanout)
    private readonly fanout: JobProducer<NotificationFanoutJob>,
  ) {}

  async list(
    principal: Principal | null,
    key: string,
    query: AnnouncementListQueryDto,
  ): Promise<Paginated<AnnouncementResponse>> {
    const contest = await this.viewers.visibleContest(principal, key);
    const { items, total } = await this.announcements.list(
      contest._id,
      query.page,
      query.pageSize,
    );
    return new Paginated(
      items.map((item) => AnnouncementResponse.from(item)),
      {
        page: query.page,
        pageSize: query.pageSize,
        total,
      },
    );
  }

  /** Legacy `ContestAnnounce`: stored, then pushed when the contest pushes announcements. */
  async create(
    principal: Principal,
    key: string,
    dto: CreateAnnouncementDto,
  ): Promise<AnnouncementResponse> {
    const contest = await this.viewers.editableContest(principal, key);
    const descriptionHtml = await this.render(contest, dto.description);
    if (contest.pushAnnouncements) await this.spendPush(contest._id);
    const announcement = await this.announcements.create({
      contest: contest._id,
      title: dto.title,
      description: dto.description,
      descriptionHtml,
    });
    await this.push(contest, announcement._id);
    return AnnouncementResponse.from(announcement);
  }

  /** Legacy admin `resend_view`: pushes again to the open streams; inboxes keep one entry per announcement, so only users the first fan-out missed are notified. */
  async resend(principal: Principal, key: string, id: string): Promise<void> {
    const contest = await this.viewers.editableContest(principal, key);
    if (!(await this.announcements.findInContest(contest._id, id)))
      throw new AppError('not_found', 404, 'No such announcement');
    if (contest.pushAnnouncements) await this.spendPush(contest._id);
    await this.push(contest, id);
  }

  /** Fixes the text in place: the post keeps its time and is not pushed again (resend does that). */
  async update(
    principal: Principal,
    key: string,
    id: string,
    dto: CreateAnnouncementDto,
  ): Promise<AnnouncementResponse> {
    const contest = await this.viewers.editableContest(principal, key);
    const updated = await this.announcements.updateInContest(contest._id, id, {
      title: dto.title,
      description: dto.description,
      descriptionHtml: await this.render(contest, dto.description),
    });
    if (!updated) throw new AppError('not_found', 404, 'No such announcement');
    return AnnouncementResponse.from(updated);
  }

  /** The composer's preview, rendered as `create` would store it; contest editors only. */
  async preview(
    principal: Principal,
    key: string,
    description: string,
  ): Promise<{ html: string }> {
    const contest = await this.viewers.editableContest(principal, key);
    return { html: await this.render(contest, description) };
  }

  async remove(principal: Principal, key: string, id: string): Promise<void> {
    const contest = await this.viewers.editableContest(principal, key);
    if (!(await this.announcements.deleteInContest(contest._id, id)))
      throw new AppError('not_found', 404, 'No such announcement');
  }

  /** Shown live on the contest stream, and written to the inboxes by the fan-out job. */
  private async push(
    contest: ContestDocument,
    announcementId: string,
  ): Promise<void> {
    if (!contest.pushAnnouncements) return;
    const event: ContestEvent = {
      type: 'announcement',
      contestId: contest._id,
      announcementId,
    };
    await publishEvent(
      this.redis,
      {
        channel: CONTEST_EVENTS_CHANNEL,
        payload: event,
        label: `Announcement ${announcementId} of contest ${contest._id}`,
      },
      this.logger,
    );
    await this.fanout.enqueue({ announcementId });
  }

  /** Every push reaches every open stream of the contest: bounded per contest, never given back. */
  private async spendPush(contestId: string): Promise<void> {
    await this.rateLimit.reserve(
      [`announcement-push:${contestId}`],
      ANNOUNCEMENT_PUSH_LIMIT,
      ANNOUNCEMENT_PUSH_WINDOW_SECONDS,
    );
  }

  /** `#C` is an anchor for the contest's problem labelled C. */
  private async render(
    contest: ContestDocument,
    text: string,
  ): Promise<string> {
    const problemLinks = await this.problemLinks(contest);
    try {
      return renderMarkdown(text, 'problem', { problemLinks });
    } catch (error) {
      if (!(error instanceof RenderLimitError)) throw error;
      throw new AppError('validation_failed', 400, error.message, {
        description: [error.message],
      });
    }
  }

  /**
   * The contest's labels and, once its problem codes are public to its viewers (it ended, or its board is visible and it
   * started), the problem page of each. Before that the HTML stores label-only anchors, which each reader's page resolves
   * from the problems that reader may see. Resolved when the text is saved, so a later reorder does not move old links.
   */
  private async problemLinks(contest: ContestDocument): Promise<ProblemLinks> {
    if (!areProblemCodesPublic(contest, new Date()))
      return {
        isLabel: (label) => isLabelShaped(label, contest.labelStyle),
        hrefs: {},
      };
    const hrefs = await this.problemHrefs(contest);
    return { isLabel: (label) => Object.hasOwn(hrefs, label), hrefs };
  }

  /** Label → problem page, labelled in contest order like the problem list. */
  private async problemHrefs(
    contest: ContestDocument,
  ): Promise<Record<string, string>> {
    const ordered = orderedProblems(contest);
    const summaries = await this.problems.findSummaries(
      ordered.map((entry) => uuidStr(entry.problem)),
    );
    const codeOf = new Map(
      summaries.map((summary) => [uuidStr(summary._id), summary.code]),
    );
    const hrefs: Record<string, string> = {};
    ordered.forEach((entry, index) => {
      const code = codeOf.get(uuidStr(entry.problem));
      if (code)
        hrefs[problemLabel(index, contest.labelStyle)] =
          sitePaths.problem(code);
    });
    return hrefs;
  }
}

/** Whether every viewer of the contest already sees its problem codes: after the end, or on a visible board once started. */
function areProblemCodesPublic(contest: ContestDocument, now: Date): boolean {
  const phase = contestPhase(contest, now);
  if (phase === 'ended') return true;
  return contest.scoreboardVisibility === 'V' && phase !== 'upcoming';
}
