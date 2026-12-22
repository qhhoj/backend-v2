import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import type { FilterQuery } from 'mongoose';
import type { Principal } from '@libs/auth';
import {
  AppError,
  InjectJob,
  invalidField,
  MINUTE_MS,
  REDIS,
  sameJson,
  unique,
} from '@libs/common';
import type { JobProducer } from '@libs/common';
import {
  contestJobs,
  contestPhase,
  purgeRankingCache,
  rescheduleFinalJudge,
  reschedulePublish,
  scoringKeyOf,
  SPECTATE,
} from '@libs/contests';
import type {
  ContestFinalJudgeJob,
  ContestPublishJob,
  ContestRescoreJob,
  FinalJudgeTarget,
  PublishTarget,
} from '@libs/contests';
import { uuidStr } from '@libs/database';
import type { Contest } from '@libs/database';
import { ProblemsRepository } from '../../problems/core/problems.repository';
import { ContestsRepository } from '../core/contests.repository';
import type { ContestDocument } from '../core/contests.repository';
import { ParticipationsRepository } from '../core/participations.repository';
import { ContestViewerService } from '../core/contest-viewer.service';
import { ContestsService } from '../core/contests.service';
import type { ContestDetailResponse } from '../core/dto/contest-detail.response';
import type { QueuedResponse } from '../core/dto/queued.response';
import type {
  CreateContestDto,
  UpdateContestDto,
} from './dto/contest-edit.dto';
import { ContestEditFieldsService } from './contest-edit-fields.service';
import { shiftedWindow } from './contest-clone-window';
import { assertWindow, withUngrantedGatesReset } from './contest-edit-rules';
import {
  chargedOrganization,
  newlyChargedOrganization,
} from '../../organizations/quota/quota-charge';
import { QuotaService } from '../../organizations/quota/quota.service';

/** `GET /contests/current` shadows a contest with this key. */
export const RESERVED_CONTEST_KEYS: readonly string[] = ['current'];

/** Longer than a save takes; a finished save starts its rescore at once. */
const RESCORE_SAVE_DELAY_MS = MINUTE_MS;

const finalJudgeTarget = (contest: Contest): FinalJudgeTarget => ({
  id: uuidStr(contest._id),
  endTime: contest.endTime,
  formatName: contest.formatName,
  formatConfig: contest.formatConfig,
});

const publishTarget = (contest: Contest): PublishTarget => ({
  id: uuidStr(contest._id),
  endTime: contest.endTime,
  publishAfterEnd: contest.publishAfterEnd,
});

const uuidStrs = (values: readonly string[]) => values.map(uuidStr);

/** A clone's stored fields: `copied` settings, hidden and unrated, without the source's counters, jobs, staff and per-user lists (the cloner becomes the only author in `insert`). */
function clonedFields(copied: Contest): Partial<Contest> {
  return {
    ...copied,
    isVisible: false,
    isRated: false,
    userCount: 0,
    virtualCount: 0,
    lockedAfter: null,
    publishAfterEnd: false,
    publishAfterEndBy: null,
    autoPublishOutcome: null,
    dataPreparedAt: null,
    managedBy: null,
    balloonStaff: [],
    exportPreparedAt: null,
    organizations: uuidStrs(copied.organizations),
    privateContestants: uuidStrs(copied.privateContestants),
    viewContestScoreboard: uuidStrs(copied.viewContestScoreboard),
    authors: [],
    curators: [],
    testers: [],
    bannedUsers: [],
    bannedJudges: [],
    rateExclude: [],
    problems: copied.problems.map((entry) => ({
      ...entry,
      problem: uuidStr(entry.problem),
    })),
  };
}

/** Matches the contest only while its organization fields are still `contest`'s. */
function unchangedOrganizations(contest: Contest): FilterQuery<Contest> {
  return {
    organizations: contest.organizations,
    isOrganizationPrivate: contest.isOrganizationPrivate,
  };
}

/** The flags the visibility gate (`assertGates`) reads. */
const VISIBILITY_FLAGS = [
  'isVisible',
  'isPrivate',
  'isOrganizationPrivate',
] as const;

/** The times `assertWindow` checks against each other. */
const WINDOW_FIELDS = [
  'startTime',
  'endTime',
  'registrationStart',
  'registrationEnd',
] as const;

/**
 * Stored values the save must still find, because the edit was checked against them: the visibility flags, the contest
 * window, and for a charged edit that the contest is still unscoped. Of two concurrent edits the loser gets a 409 and
 * its charge is refunded.
 */
function pinnedFields(
  contest: Contest,
  fields: Partial<Contest>,
  isCharged: boolean,
): FilterQuery<Contest> {
  const touches = (group: readonly (keyof Contest)[]) =>
    group.some((field) => fields[field] !== undefined);
  const pinned: (keyof Contest)[] = [
    ...(touches(VISIBILITY_FLAGS) ? VISIBILITY_FLAGS : []),
    ...(touches(WINDOW_FIELDS) ? WINDOW_FIELDS : []),
    ...(isCharged ? ['isOrganizationPrivate' as const] : []),
  ];
  return Object.fromEntries(pinned.map((field) => [field, contest[field]]));
}

@Injectable()
export class ContestEditingService {
  private readonly logger = new Logger(ContestEditingService.name);

  constructor(
    private readonly contests: ContestsRepository,
    private readonly contestsService: ContestsService,
    private readonly viewers: ContestViewerService,
    private readonly editFields: ContestEditFieldsService,
    private readonly problems: ProblemsRepository,
    private readonly participationRows: ParticipationsRepository,
    @InjectJob(contestJobs.rescore)
    private readonly rescores: JobProducer<ContestRescoreJob>,
    @InjectJob(contestJobs.finalJudge)
    private readonly finalJudges: JobProducer<ContestFinalJudgeJob>,
    @InjectJob(contestJobs.publish)
    private readonly publishes: JobProducer<ContestPublishJob>,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly quota: QuotaService,
  ) {}

  /** Legacy `CreateContest`: the creator becomes an author. */
  async create(
    principal: Principal,
    dto: CreateContestDto,
  ): Promise<ContestDetailResponse> {
    if (RESERVED_CONTEST_KEYS.includes(dto.key))
      throw invalidField('key', 'This key is reserved.', 'key_reserved');
    const contest = await this.insert(principal, {
      ...(await this.editFields.toFields(principal, dto, null)),
      key: dto.key,
    });
    return this.contestsService.detail(principal, contest.key);
  }

  /** Legacy `ContestClone`: settings and problems are copied, the cloner is the only author, and per-contest collections stay with the source. A `startTime` moves the copy's whole window there. The copy starts hidden and unrated, a gated setting the cloner may not set is reset (`withUngrantedGatesReset`), its window passes the create rules (`assertWindow`), and each problem must be one the cloner may add to the copy's scope (`assertProblemsAdmitted`). */
  async clone(
    principal: Principal,
    key: string,
    newKey: string,
    startTime?: string,
  ): Promise<ContestDetailResponse> {
    const source = await this.viewers.editableContest(principal, key);
    if (RESERVED_CONTEST_KEYS.includes(newKey))
      throw invalidField('key', 'This key is reserved.', 'key_reserved');
    const { _id, createdAt, updatedAt, ...settings } =
      source.toObject() as Contest & {
        createdAt?: Date;
        updatedAt?: Date;
      };
    void [_id, createdAt, updatedAt];
    const copied = withUngrantedGatesReset(principal, {
      ...settings,
      ...(startTime && shiftedWindow(settings, new Date(startTime))),
    }) as Contest;
    assertWindow(principal, copied);
    const scope = {
      organizations: copied.organizations.map(uuidStr),
      isOrganizationPrivate: copied.isOrganizationPrivate,
    };
    await this.editFields.assertOrganizationRights(principal, scope, null);
    await this.editFields.assertProblemsAdmitted(
      principal,
      copied.problems.map((entry) => uuidStr(entry.problem)),
      { current: null, scope },
    );
    const contest = await this.insert(principal, {
      ...clonedFields(copied),
      key: newKey,
    });
    return this.contestsService.detail(principal, contest.key);
  }

  /** The caller becomes an author; FSO judging is scheduled for the new end. Shared with the sync API, which validates through `ContestEditFieldsService` itself. An organization-private contest is charged to its first listed organization, refunded when the create fails. */
  async insert(
    principal: Principal,
    fields: Partial<Contest>,
  ): Promise<ContestDocument> {
    const contest = await this.quota.charged(
      chargedOrganization(principal, fields),
      { kind: 'contest', userId: principal.userId, ref: fields.key ?? '' },
      () =>
        this.contests.create({
          ...fields,
          authors: unique([...(fields.authors ?? []), principal.userId]),
        }),
    );
    await this.rescheduleEndJobs({ previous: null, next: contest });
    return contest;
  }

  /** FSO judging and the automatic publish both fire at the end, so one change of end time or switch moves both. */
  private async rescheduleEndJobs(change: {
    previous: Contest | null;
    next: Contest;
  }): Promise<void> {
    const { previous, next } = change;
    await rescheduleFinalJudge(this.finalJudges, {
      previous: previous && finalJudgeTarget(previous),
      next: finalJudgeTarget(next),
    });
    await reschedulePublish(this.publishes, {
      previous: previous && publishTarget(previous),
      next: publishTarget(next),
    });
  }

  /** Scoring edits queue a rescore; a new lock is copied onto live submissions. */
  async update(
    principal: Principal,
    key: string,
    dto: UpdateContestDto,
  ): Promise<ContestDetailResponse> {
    const contest = await this.viewers.editableContest(principal, key);
    const fields = await this.editFields.toFields(principal, dto, contest);
    // The organization rights were checked against these stored values, so the save holds only while they are unchanged.
    const touchesOrganizations =
      fields.organizations !== undefined ||
      fields.isOrganizationPrivate !== undefined;
    const guard = touchesOrganizations ? unchangedOrganizations(contest) : {};
    await this.applyFields(principal, contest, fields, guard);
    return this.contestsService.detail(principal, key);
  }

  /** Writes already-validated fields and runs every follow-up of an edit. Shared with the sync API, which validates through `ContestEditFieldsService` itself. An edit that makes a contest organization-scoped (see `newlyChargedOrganization`) is charged to its first listed organization like a create, refunded when the save fails. */
  async applyFields(
    principal: Principal,
    contest: ContestDocument,
    fields: Partial<Contest>,
    guard: FilterQuery<Contest> = {},
  ): Promise<void> {
    const { lockedAfter, ...saved } = fields;
    const refusal = await this.pendingRefusal(contest, fields);
    if (refusal) throw refusal;
    const rescoreId = await this.rescoreAfterSave(contest, saved);
    const charged = newlyChargedOrganization(principal, contest, fields);
    const saveGuard = {
      ...pinnedFields(contest, fields, charged !== null),
      ...guard,
    };
    // The re-check runs inside the charged work, so a save it undoes is refunded like any failed save.
    const updated = await this.quota.charged(
      charged,
      { kind: 'contest', userId: principal.userId, ref: contest.key },
      async () => {
        const stored = await this.save(contest, saved, saveGuard);
        await this.undoIfRefused(contest, saved);
        return stored;
      },
    );
    // Cached boards embed the contest's problems, labels and timeout, not only standings.
    await this.purgeBoards(contest._id);
    if (rescoreId)
      await this.rescores.bestEffort(
        `Rescore of contest ${contest._id} not brought forward`,
        async () => (await this.rescores.job(rescoreId))?.promote(),
      );
    await this.clearDroppedSpectators(contest, updated);
    await this.rescheduleEndJobs({ previous: contest, next: updated });
    if (
      lockedAfter !== undefined &&
      !sameJson(lockedAfter, contest.lockedAfter)
    )
      await this.saveLock(contest._id, lockedAfter);
  }

  /**
   * Queued before the save, so no stored scoring edit is left without its rescore; a rescore after a refused save
   * changes nothing. `endTime` is part of the scoring: the rescore's follow-up re-rates a contest that has ratings.
   */
  private async rescoreAfterSave(
    contest: ContestDocument,
    fields: Partial<Contest>,
  ): Promise<string | null> {
    const next = { ...contest.toObject(), ...fields } as Contest;
    if (scoringKeyOf(next) === scoringKeyOf(contest)) return null;
    const jobId = randomUUID();
    await this.rescores.add(
      { contestId: contest._id },
      { jobId, delay: RESCORE_SAVE_DELAY_MS },
    );
    return jobId;
  }

  /** The contest shows the lock last, so the next save repeats a copy that failed; the second copy reaches submissions sent during the first. */
  private async saveLock(
    contestId: string,
    lockedAfter: Date | null,
  ): Promise<void> {
    await this.contests.propagateLock(contestId, lockedAfter);
    await this.contests.update(contestId, { lockedAfter });
    await this.contests.propagateLock(contestId, lockedAfter);
  }

  /** Logged only: the edit is stored, and a board left behind expires. */
  private async purgeBoards(contestId: string): Promise<void> {
    await purgeRankingCache(this.redis, contestId).catch((error: Error) =>
      this.logger.error(
        `Boards of contest ${contestId} not purged: ${error.message}`,
      ),
    );
  }

  /** A user no longer an author, curator or tester leaves the spectator row that role gave them (the pointer is compare-and-set, so a contestant row it points at stays). */
  private async clearDroppedSpectators(
    previous: Contest,
    next: Contest,
  ): Promise<void> {
    const staffOf = (contest: Contest) =>
      new Set(
        [...contest.authors, ...contest.curators, ...contest.testers].map(
          uuidStr,
        ),
      );
    const remaining = staffOf(next);
    const dropped = [...staffOf(previous)].filter(
      (userId) => !remaining.has(userId),
    );
    for (const userId of dropped) {
      const spectating = await this.participationRows.findOne(
        previous._id,
        userId,
        SPECTATE,
      );
      if (spectating)
        await this.participationRows.clearCurrent(userId, spectating._id);
    }
  }

  /** A problem delete or a pending submission can land between its check and the write: check again and put every saved field back, so the edit is refused as if the other had come first. A save landing between the write and the revert is overwritten (last write wins, as between two editors). */
  private async undoIfRefused(
    contest: ContestDocument,
    fields: Partial<Contest>,
  ): Promise<void> {
    const refusal =
      (await this.deletedProblemRefusal(fields)) ??
      (await this.pendingRefusal(contest, fields));
    if (!refusal) return;
    await this.contests.revert(
      contest,
      Object.keys(fields) as (keyof Contest)[],
    );
    // A board built from the saved fields must not outlive the revert.
    await this.purgeBoards(contest._id);
    throw refusal;
  }

  private async deletedProblemRefusal(
    fields: Partial<Contest>,
  ): Promise<AppError | null> {
    if (fields.problems === undefined) return null;
    const ids = fields.problems.map((entry) => uuidStr(entry.problem));
    return (await this.problems.findByIds(ids)).length === ids.length
      ? null
      : invalidField('problems', 'Unknown problem.');
  }

  /** Pending final submissions would never be judged once the contest leaves `final_submission`. */
  private async pendingRefusal(
    contest: ContestDocument,
    fields: Partial<Contest>,
  ): Promise<AppError | null> {
    const isLeaving =
      contest.formatName === 'final_submission' &&
      fields.formatName !== undefined &&
      fields.formatName !== contest.formatName;
    return isLeaving && (await this.contests.hasPendingSubmissions(contest._id))
      ? new AppError(
          'conflict',
          409,
          'Judge the pending submissions before leaving final_submission',
        )
      : null;
  }

  /** Changed rules raise the revision inside the same update; a concurrent change of the rules, or of the state `guard` names, is a conflict. */
  private async save(
    contest: ContestDocument,
    fields: Partial<Contest>,
    guard: FilterQuery<Contest>,
  ): Promise<ContestDocument> {
    const updated =
      fields.rules === undefined || fields.rules === contest.rules
        ? await this.contests.update(contest._id, fields, guard)
        : await this.contests.updateRules(
            contest._id,
            contest.rules,
            fields,
            guard,
          );
    if (!updated)
      throw new AppError(
        'conflict',
        409,
        'The contest changed meanwhile; reload and save again',
      );
    return updated;
  }

  /** An editor's manual rescore (legacy admin action). */
  async rescore(principal: Principal, key: string): Promise<QueuedResponse> {
    const contest = await this.viewers.editableContest(principal, key);
    await this.rescores.add({ contestId: contest._id });
    return { queued: true };
  }

  /** Legacy admin "judge final submissions" for an FSO contest that has started: like the old admin (which only warned), a running contest may be judged early, and what is submitted later waits for the end. */
  async judgeFinal(
    principal: Principal,
    key: string,
    now = new Date(),
  ): Promise<QueuedResponse> {
    const contest = await this.viewers.editableContest(principal, key);
    if (contest.formatName !== 'final_submission')
      throw new AppError(
        'conflict',
        409,
        'Only final-submission contests are judged at the end',
      );
    if (contestPhase(contest, now) === 'upcoming')
      throw new AppError('conflict', 409, 'The contest has not started');
    await this.finalJudges.add({ contestId: contest._id, manual: true });
    return { queued: true };
  }
}
