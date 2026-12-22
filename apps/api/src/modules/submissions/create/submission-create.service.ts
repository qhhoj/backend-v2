import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type Redis from 'ioredis';
import { hasPermission } from '@libs/auth';
import type { AuthContext, Principal } from '@libs/auth';
import {
  AppError,
  invalidField,
  MAX_UPLOAD_BYTES,
  RateLimitService,
  REDIS,
  sameJson,
  StorageService,
  SUBMISSION_FILE_DIR,
  validationPipe,
  withRedisLock,
} from '@libs/common';
import { contestPhase, LIVE, SPECTATE } from '@libs/contests';
import {
  judgedProblemIdOf,
  SUBMISSION_PRIORITY,
  uuidStr,
} from '@libs/database';
import type { Language } from '@libs/database';
import {
  BridgeCommandsService,
  submissionEvent,
  SubmissionEventsService,
} from '@libs/judging';
import { ProblemDataFilesService } from '@libs/problems';
import { ContestAccess } from '../../contests/core/contest-access';
import { ContestsRepository } from '../../contests/core/contests.repository';
import { ParticipationsRepository } from '../../contests/core/participations.repository';
import { CurrentContestService } from '../../contests/core/current-contest.service';
import type { CurrentParticipation } from '../../contests/core/current-contest.service';
import { JudgesRepository } from '../../judges/judges.repository';
import { LanguagesQuerier } from '../../problems/catalog/languages.querier';
import { ProblemAccess } from '../../problems/core/problem-access';
import type { ProblemDocument } from '../../problems/core/problems.repository';
import { ProblemsRepository } from '../../problems/core/problems.repository';
import { ProblemsService } from '../../problems/core/problems.service';
import { readMultipartForm } from '../../shared/multipart';
import { SUBMIT_FILE_FIELDS, SubmitFileDto } from './dto/submit-file.dto';
import type { SubmitDto } from './dto/submit.dto';
import type { SubmitResponse } from './dto/submit.response';
import { submittedFile } from './submission-file';
import {
  FINAL_PENDING_LIMIT,
  SUBMIT_LIMIT,
  SUBMIT_WINDOW_SECONDS,
  UNFINISHED_LIMIT,
  USER_LOCK_SECONDS,
} from '../core/rate-limits';
import { SubmissionsRepository } from '../core/submissions.repository';
import type {
  NewContestSubmission,
  NewSubmission,
} from '../core/submissions.repository';

/** How a submission inside the current contest is stored. */
interface ContestPlan {
  fields: Omit<NewSubmission, 'user' | 'problem' | 'language'>;
  entry: NewContestSubmission;
  maxSubmissions: number | null;
  /** A running FSO contest: stored PD, judged at its end; these skip the unfinished limit (PD rows are not unfinished) and are capped per participation and problem instead. */
  finalOnly: boolean;
  /** Live rows copy the contest's lock. */
  takesLock: boolean;
}

/** Typed text, or an upload that is saved to media just before its row is written and removed again if the row is not. */
type PendingSource = { text: string } | { file: Buffer; path: string };

/** What one submit call wants stored and judged. */
interface SubmissionDraft {
  problem: ProblemDocument;
  language: Language;
  judgeId: string | undefined;
  source: PendingSource;
}

function assertNotBanned(principal: Principal, problem: ProblemDocument): void {
  if (
    !principal.isSuperuser &&
    problem.bannedUsers.map(uuidStr).includes(principal.userId)
  )
    throw new AppError(
      'banned_from_problem',
      403,
      'You are banned from submitting to this problem',
    );
}

/** An externally judged problem has no judge to pin and takes typed source only. */
function assertExternalAllowed(
  problem: ProblemDocument,
  { judgeId, isFileUpload }: { judgeId?: string; isFileUpload: boolean },
): void {
  if (!problem.externalJudge?.isActive) return;
  if (judgeId !== undefined)
    throw invalidField(
      'judgeId',
      'This problem is judged by an external judge: a judge cannot be chosen.',
      'external_problem_no_judge_pin',
    );
  if (isFileUpload)
    throw invalidField(
      'file',
      'This problem is judged by an external judge: file submissions are not accepted.',
      'external_problem_no_file',
    );
}

/** Legacy `ProblemSubmit.form_valid`; inside a current contest that lists the problem the submission is a contest submission (priority 0, lock, pretests, `maxSubmissions`, FSO pending). */
@Injectable()
export class SubmissionCreateService {
  constructor(
    private readonly problems: ProblemsService,
    private readonly problemRows: ProblemsRepository,
    private readonly languages: LanguagesQuerier,
    private readonly judges: JudgesRepository,
    private readonly submissions: SubmissionsRepository,
    private readonly commands: BridgeCommandsService,
    private readonly events: SubmissionEventsService,
    private readonly rateLimit: RateLimitService,
    private readonly currentContest: CurrentContestService,
    private readonly contests: ContestsRepository,
    private readonly participations: ParticipationsRepository,
    private readonly storage: StorageService,
    private readonly dataFiles: ProblemDataFilesService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** A typed source for a language that is not file-only. */
  async submit(
    auth: AuthContext,
    code: string,
    dto: SubmitDto,
  ): Promise<SubmitResponse> {
    const problem = await this.problems.visibleProblem(auth.principal, code);
    await this.reserveSubmit(auth.principal);
    const language = this.assertLanguage(problem, dto.language, {
      isFileUpload: false,
    });
    return this.create(auth.principal, {
      problem,
      language,
      judgeId: dto.judgeId,
      source: { text: dto.source },
    });
  }

  /** Legacy file submission: a multipart form (`language`, optional `judgeId`, `file`) for a file-only language; the file is stored under the media root and its media URL becomes the source (the bridge makes it absolute for the judge). */
  async submitFile(
    auth: AuthContext,
    code: string,
    request: FastifyRequest,
  ): Promise<SubmitResponse> {
    const problem = await this.problems.visibleProblem(auth.principal, code);
    await this.reserveSubmit(auth.principal);
    assertExternalAllowed(problem, { isFileUpload: true });
    const upload = await readMultipartForm(
      request,
      MAX_UPLOAD_BYTES,
      SUBMIT_FILE_FIELDS,
    );
    const dto = (await validationPipe.transform(upload.fields, {
      type: 'body',
      metatype: SubmitFileDto,
    })) as SubmitFileDto;
    const language = this.assertLanguage(problem, dto.language, {
      isFileUpload: true,
    });
    const file = await submittedFile(language, upload);
    const path = `${SUBMISSION_FILE_DIR}/${problem.code}/${auth.principal.userId}/${randomUUID()}.${language.extension}`;
    return this.create(auth.principal, {
      problem,
      language,
      judgeId: dto.judgeId,
      source: { file, path },
    });
  }

  /** Every attempt spends the per-user submit budget, taken before an upload is read (never released). */
  private async reserveSubmit(principal: Principal): Promise<void> {
    await this.rateLimit.reserve(
      [`submit:user:${principal.userId}`],
      SUBMIT_LIMIT,
      SUBMIT_WINDOW_SECONDS,
    );
  }

  /** Not banned, a chosen judge only for editors and only when online with the problem; then the contest's submission cap and the unfinished-submission limit. The row is dated with the instant the contest window was checked against, so a submission is a contest submission exactly when its date is inside the window, however long the lock and the limits take. */
  private async create(
    principal: Principal,
    draft: SubmissionDraft,
  ): Promise<SubmitResponse> {
    assertNotBanned(principal, draft.problem);
    assertExternalAllowed(draft.problem, {
      judgeId: draft.judgeId,
      isFileUpload: false,
    });
    await this.assertHasTests(draft.problem);
    if (draft.judgeId !== undefined)
      await this.assertJudge(
        principal,
        draft.problem,
        draft.judgeId,
        draft.language.key,
      );
    const now = new Date();
    const plan = this.contestPlan(
      principal,
      await this.currentContest.current(principal, now),
      draft.problem._id,
      now,
    );
    const id = await this.insertWithinLimits(principal, { draft, plan, now });
    const isWaiting = plan !== null && (await this.followContest(id, plan));
    if (!isWaiting) await this.announceQueued(id, principal, draft);
    return { id };
  }

  /** An edit of the contest saved since it was read missed this row, so the lock and the wait for final judging are read again; true while the row waits. */
  private async followContest(id: string, plan: ContestPlan): Promise<boolean> {
    const contest = await this.contests.findById(plan.entry.contest);
    if (!contest) return plan.finalOnly;
    if (
      plan.takesLock &&
      !sameJson(contest.lockedAfter, plan.fields.lockedAfter)
    )
      await this.submissions.setLockedAfter(id, contest.lockedAfter);
    if (!plan.finalOnly || contest.formatName === 'final_submission')
      return plan.finalOnly;
    return !(await this.submissions.queuePending(
      id,
      SUBMISSION_PRIORITY.contest,
    ));
  }

  /** A judge-graded problem without an `init.yml` or without a data-version stamp (a mirror's data is its root's) has no saved test cases, so every run would end in an internal error. Gated on the files, not on `data.cases`: some working problems keep an `init.yml` with no cases in Mongo. */
  private async assertHasTests(problem: ProblemDocument): Promise<void> {
    if (problem.externalJudge?.isActive) return;
    const judgedId = judgedProblemIdOf(problem);
    const code =
      judgedId === uuidStr(problem._id)
        ? problem.code
        : await this.problemRows.codeById(judgedId);
    if (code && (await this.dataFiles.hasTests(code))) return;
    throw new AppError(
      'problem_has_no_tests',
      409,
      'This problem has no test cases yet, so it cannot be judged. Ask the problem setter to add them.',
    );
  }

  /** Spam-permitted users skip the per-user lock unless a contest cap applies; everyone else counts under it, so two parallel submits cannot both pass a limit. */
  private insertWithinLimits(
    principal: Principal,
    {
      draft,
      plan,
      now,
    }: { draft: SubmissionDraft; plan: ContestPlan | null; now: Date },
  ): Promise<string> {
    const insertRow = () =>
      this.insert(
        {
          user: principal.userId,
          problem: draft.problem._id,
          language: draft.language._id,
          pinnedJudge: draft.judgeId ?? null,
          date: now,
          ...plan?.fields,
        },
        draft.source,
        plan?.entry ?? null,
      );
    const canSpam = hasPermission(principal, 'judge.spam_submission');
    const contestCap = plan?.maxSubmissions ?? null;
    if (canSpam && contestCap === null && !plan?.finalOnly) return insertRow();
    return withRedisLock(
      this.redis,
      {
        key: `submit-lock:user:${principal.userId}`,
        ttlSeconds: USER_LOCK_SECONDS,
        // An uploaded file is saved under the lock, which can take longer than the expiry.
        renew: true,
        busyMessage: 'Another submission is being created; try again',
      },
      async () => {
        if (plan && contestCap !== null)
          await this.assertUnderContestCap(
            plan.entry.participation,
            draft.problem._id,
            contestCap,
          );
        if (plan?.finalOnly)
          await this.assertUnderPendingLimit(
            plan.entry.participation,
            draft.problem._id,
          );
        else if (!canSpam)
          await this.assertUnderUnfinishedLimit(principal.userId);
        return insertRow();
      },
    );
  }

  private async assertUnderContestCap(
    participationId: string,
    problemId: string,
    maxSubmissions: number,
  ): Promise<void> {
    if (
      (await this.participations.countAttempts(participationId, problemId)) >=
      maxSubmissions
    )
      throw new AppError(
        'contest_submission_limit',
        403,
        'You have used every submission allowed for this problem',
      );
  }

  private async assertUnderPendingLimit(
    participationId: string,
    problemId: string,
  ): Promise<void> {
    if (
      (await this.participations.countPending(participationId, problemId)) >=
      FINAL_PENDING_LIMIT
    )
      throw new AppError(
        'final_pending_limit',
        429,
        `You have ${FINAL_PENDING_LIMIT} submissions to this problem waiting for the final judging`,
      );
  }

  private async assertUnderUnfinishedLimit(userId: string): Promise<void> {
    if ((await this.submissions.countUnfinished(userId)) >= UNFINISHED_LIMIT)
      throw new AppError(
        'unfinished_submission_limit',
        429,
        'Wait until your earlier submissions are judged',
      );
  }

  /** Publishes the queued event, then asks the bridge to judge the row (on the chosen judge, or any when none). */
  private async announceQueued(
    submissionId: string,
    principal: Principal,
    { problem, judgeId }: SubmissionDraft,
  ): Promise<void> {
    await this.events.publish(
      submissionEvent(
        { submissionId, userId: principal.userId, problemId: problem._id },
        'queued',
        'QU',
      ),
    );
    await this.commands.judge([submissionId], judgeId ?? null);
  }

  private async insert(
    fields: NewSubmission,
    source: PendingSource,
    contestEntry: NewContestSubmission | null,
  ): Promise<string> {
    if ('text' in source)
      return this.submissions.create(fields, source.text, contestEntry);
    const url = await this.storage.save(source.path, source.file);
    try {
      return await this.submissions.create(fields, url, contestEntry);
    } catch (error) {
      await this.storage.delete(source.path).catch(() => undefined);
      throw error;
    }
  }

  /** Legacy `form_valid` in a contest: only when the current contest lists the problem. A spectator who is not contest staff (a contestant whose window ended) cannot submit to it until the contest ends (403 `spectator_cannot_submit`), then submits as practice; contest staff keep contest submissions on their spectator row (hidden, no standings effect), as in legacy. */
  private contestPlan(
    principal: Principal,
    current: CurrentParticipation | null,
    problemId: string,
    now: Date,
  ): ContestPlan | null {
    const entry = current?.contest.problems.find(
      (candidate) => uuidStr(candidate.problem) === problemId,
    );
    if (!current || !entry) return null;
    const { contest, participation } = current;
    if (
      participation.virtual === SPECTATE &&
      !ContestAccess.isContestStaff(
        principal,
        ContestAccess.accessView(contest),
      )
    ) {
      if (contestPhase(contest, now) !== 'ended')
        throw new AppError(
          'spectator_cannot_submit',
          403,
          'Spectators cannot submit during the contest',
        );
      return null;
    }
    const takesLock = participation.virtual === LIVE;
    const isPretest = contest.runPretestsOnly && entry.isPretested;
    const finalOnly =
      contest.formatName === 'final_submission' &&
      contestPhase(contest, now) !== 'ended';
    return {
      fields: {
        priority: SUBMISSION_PRIORITY.contest,
        contest: contest._id,
        lockedAfter: takesLock ? contest.lockedAfter : null,
        isPretested: isPretest,
        status: finalOnly ? 'PD' : 'QU',
      },
      entry: {
        participation: participation._id,
        contest: contest._id,
        problem: problemId,
        isPretest,
      },
      maxSubmissions: entry.maxSubmissions,
      finalOnly,
      takesLock,
    };
  }

  /** An allowed language of the problem, file-only exactly when the route takes a file. */
  private assertLanguage(
    problem: ProblemDocument,
    languageId: string,
    { isFileUpload }: { isFileUpload: boolean },
  ): Language {
    const language = this.languages.byId(languageId);
    if (
      !language ||
      !problem.allowedLanguages.map(uuidStr).includes(languageId)
    )
      throw invalidField(
        'language',
        'This language is not allowed for this problem.',
      );
    if (!language.isActive)
      throw invalidField(
        'language',
        'This language is turned off for new submissions.',
        'language_inactive',
      );
    if (language.fileOnly !== isFileUpload)
      throw language.fileOnly
        ? invalidField(
            'language',
            'This language takes a file: use the file submit route.',
            'language_takes_file',
          )
        : invalidField(
            'language',
            'This language takes a typed source, not a file.',
            'language_takes_text',
          );
    return language;
  }

  /** Legacy `judge_choices`: editors only, among online judges that run the language (judges no longer report problems: every judge sees the whole data root). */
  private async assertJudge(
    principal: Principal,
    problem: ProblemDocument,
    judgeName: string,
    languageKey: string,
  ): Promise<void> {
    if (!ProblemAccess.canEdit(principal, ProblemAccess.accessView(problem)))
      throw new AppError(
        'forbidden',
        403,
        'Only problem editors can choose a judge',
        undefined,
        undefined,
        {
          issues: [
            {
              field: 'judgeId',
              code: 'judge_choice_forbidden',
              message: 'Only problem editors can choose a judge',
            },
          ],
        },
      );
    if (!(await this.judges.isOnlineFor(judgeName, languageKey)))
      throw invalidField(
        'judgeId',
        'That judge is offline, or does not run this language.',
        'judge_unavailable',
      );
  }
}
