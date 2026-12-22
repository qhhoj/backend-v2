import { Injectable } from '@nestjs/common';
import { hasPermission } from '@libs/auth';
import type { AuthContext, Principal } from '@libs/auth';
import { AppError } from '@libs/common';
import { uuidStr } from '@libs/database';
import type { ExternalJudgeLink } from '@libs/database';
import { ExternalJudgeClient } from '@libs/judging';
import { fieldDiff } from '@libs/problems';
import { LanguagesQuerier } from '../catalog/languages.querier';
import { ProblemEditPolicyService } from '../editing/problem-edit-policy.service';
import type { ProblemDocument } from '../core/problems.repository';
import { ProblemsRepository } from '../core/problems.repository';
import { RevisionsRepository } from '../../shared/revisions.repository';
import type { PutExternalJudgeDto } from './dto/external-judge.dto';
import type {
  ExternalJudgeLinkResponse,
  ProblemExternalJudgeResponse,
} from './dto/external-judge.response';

/** The two fields a link change writes, in the form a revision records. */
function linkFields(problem: ProblemDocument) {
  return {
    externalJudge: problem.externalJudge && linkResponse(problem.externalJudge),
    allowedLanguages: problem.allowedLanguages.map(uuidStr),
  };
}

/** The `allowedLanguages` to put back when an active link ends: those from before it, none when the link was not active. */
function restoredLanguages(problem: ProblemDocument) {
  const previous = problem.externalJudge?.previousLanguages;
  return previous ? { allowedLanguages: previous } : {};
}

function linkResponse(link: ExternalJudgeLink): ExternalJudgeLinkResponse {
  return {
    isActive: link.isActive,
    oj: link.oj,
    problemId: link.problemId,
    title: link.title,
    languages: link.languages.map((entry) => ({
      languageId: uuidStr(entry.language),
      remoteId: entry.remoteId,
      remoteName: entry.remoteName,
    })),
    verifiedAt: link.verifiedAt,
  };
}

/** A problem's external judge link: read, replace, remove. Its editors may change it (as on the old site), except as `linkableProblem` says. */
@Injectable()
export class ProblemExternalJudgeService {
  constructor(
    private readonly policy: ProblemEditPolicyService,
    private readonly problems: ProblemsRepository,
    private readonly revisions: RevisionsRepository,
    private readonly languages: LanguagesQuerier,
    private readonly client: ExternalJudgeClient,
  ) {}

  async get(
    auth: AuthContext,
    code: string,
  ): Promise<ProblemExternalJudgeResponse> {
    const problem = await this.policy.editableProblem(auth.principal, code);
    return this.answer(problem);
  }

  /** Stores the link. While it is active, `allowedLanguages` are exactly the mapped languages, so the submit check only offers what the remote OJ takes; when it stops being active the earlier list comes back. */
  async put(
    auth: AuthContext,
    code: string,
    dto: PutExternalJudgeDto,
  ): Promise<ProblemExternalJudgeResponse> {
    const problem = await this.linkableProblem(auth.principal, code);
    this.assertCanBeActive(dto);
    this.assertMappable(dto);
    const link = this.linkOf(problem.externalJudge, dto, problem);
    const changes: Record<string, unknown> = { externalJudge: link };
    if (link.isActive)
      changes.allowedLanguages = link.languages.map((entry) => entry.language);
    else Object.assign(changes, restoredLanguages(problem));
    return this.write(auth, problem, changes);
  }

  /** The problem goes back to judge-v2 with the `allowedLanguages` it had before the link. */
  async remove(
    auth: AuthContext,
    code: string,
  ): Promise<ProblemExternalJudgeResponse> {
    const problem = await this.linkableProblem(auth.principal, code);
    return this.write(auth, problem, {
      externalJudge: null,
      ...restoredLanguages(problem),
    });
  }

  /** The link decides what the problem is judged against, so on a manually managed or mirror problem, whose test data its editors cannot write (`ProblemDataStore.writableProblem`), only `judge.edit_all_problem` sets or removes it. */
  private async linkableProblem(
    principal: Principal,
    code: string,
  ): Promise<ProblemDocument> {
    const problem = await this.policy.editableProblem(principal, code);
    if (
      (problem.isManuallyManaged || problem.mirrorOf !== null) &&
      !hasPermission(principal, 'judge.edit_all_problem')
    )
      throw new AppError(
        'forbidden',
        403,
        'Linking a manually managed or mirror problem requires judge.edit_all_problem',
      );
    return problem;
  }

  private async write(
    auth: AuthContext,
    original: ProblemDocument,
    changes: Record<string, unknown>,
  ): Promise<ProblemExternalJudgeResponse> {
    const before = linkFields(original);
    await this.problems.update(original._id, changes);
    const updated = await this.problems.findById(original._id);
    if (!updated) throw new AppError('not_found', 404, 'No such problem');
    const diff = fieldDiff(before, linkFields(updated));
    if (Object.keys(diff).length)
      await this.revisions.append({
        entity: 'problem',
        entityId: original._id,
        action: 'edit',
        userId: auth.principal.userId,
        changes: diff,
        comment: 'External judge changed',
      });
    return this.answer(updated);
  }

  private answer(problem: ProblemDocument): ProblemExternalJudgeResponse {
    return {
      connected: this.client.isConfigured(),
      link: problem.externalJudge && linkResponse(problem.externalJudge),
    };
  }

  /** An active link sends submissions to the external judge, which would never take them while none is configured. An inactive link sends nothing, so it is still stored. */
  private assertCanBeActive(dto: PutExternalJudgeDto): void {
    if (dto.isActive && !this.client.isConfigured())
      throw new AppError(
        'external_judge_not_configured',
        409,
        'No external judge is configured, so a link cannot be active',
      );
  }

  /** Every mapped language exists and takes typed source; an active link maps at least one, or nobody could submit. */
  private assertMappable(dto: PutExternalJudgeDto): void {
    const problems = dto.languages.flatMap(({ languageId }) => {
      const language = this.languages.byId(languageId);
      if (!language) return [`Unknown language ${languageId}.`];
      return language.fileOnly
        ? [`${language.name} takes a file and cannot be mapped.`]
        : [];
    });
    if (dto.isActive && dto.languages.length === 0)
      problems.push('An active link needs at least one language.');
    if (problems.length)
      throw new AppError('validation_failed', 400, 'Invalid language mapping', {
        languages: problems,
      });
  }

  /** The title and verification stamp follow the request, else carry over while the link still points at the same remote problem. */
  private linkOf(
    existing: ExternalJudgeLink | null,
    dto: PutExternalJudgeDto,
    problem: ProblemDocument,
  ): ExternalJudgeLink {
    const isSame =
      existing?.oj === dto.oj && existing.problemId === dto.problemId;
    return {
      isActive: dto.isActive,
      oj: dto.oj,
      problemId: dto.problemId,
      title: dto.title ?? (isSame ? existing.title : ''),
      languages: dto.languages.map((entry) => ({
        language: entry.languageId,
        remoteId: entry.remoteId,
        remoteName: entry.remoteName ?? '',
      })),
      verifiedAt:
        dto.title !== undefined
          ? new Date()
          : isSame
            ? existing.verifiedAt
            : null,
      previousLanguages: dto.isActive
        ? (existing?.previousLanguages ?? problem.allowedLanguages)
        : null,
    };
  }
}
