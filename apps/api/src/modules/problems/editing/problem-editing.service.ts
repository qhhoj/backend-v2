import { Injectable, Logger } from '@nestjs/common';
import { hasPermission } from '@libs/auth';
import type { AuthContext, Principal } from '@libs/auth';
import { AppError, unique, ValidationFailedError } from '@libs/common';
import { BASE_STATEMENT_LANGUAGE, uuidStr } from '@libs/database';
import type { Problem } from '@libs/database';
import { fieldDiff, ProblemDataFilesService } from '@libs/problems';
import type { FilterQuery } from 'mongoose';
import { DiscordWebhooksService } from '@libs/community';
import {
  chargedOrganization,
  newlyChargedOrganization,
} from '../../organizations/quota/quota-charge';
import { QuotaService } from '../../organizations/quota/quota.service';
import { CreateProblemDto, UpdateProblemDto } from './dto/problem-edit.dto';
import { ProblemDetailResponse } from '../core/dto/problem-detail.response';
import { LanguagesQuerier } from '../catalog/languages.querier';
import type { CreationTarget } from '../../organizations/creation/organization-creation-rights.service';
import { assertOrganizationCodePrefix } from './organization-code-prefix';
import { OrganizationProblemRules } from './organization-problem-rules.service';
import { ProblemEditPolicyService } from './problem-edit-policy.service';
import {
  assertCodeAvailable,
  assertNoDataDirectory,
  toFields,
  withCodeTaken,
  withoutRenderedHtml,
} from './problem-edit-fields';
import { ProblemEvents } from '../core/problem.events';
import { problemChargeSubject } from '../quota/problem-charge-subject';
import { ProblemStorageQuota } from '../quota/problem-storage-quota.service';
import {
  isTrustedMarkupWriter,
  markupTrustAfterSave,
  renderField,
  styleOf,
} from './problem-markup';
import {
  ProblemsRepository,
  type ProblemDocument,
} from '../core/problems.repository';
import { ProblemsService } from '../core/problems.service';
import { RevisionsRepository } from '../../shared/revisions.repository';

/** What a submission or a user's points are worth depends on these (legacy rescored on each). */
const RESCORE_FIELDS = ['points', 'partial', 'isOrganizationPrivate'] as const;
/** Revision comment when the edit carries no `changeMessage`. */
const DEFAULT_EDIT_COMMENT = 'Edited from site';
/** Besides the statement text, the rendered PDF shows these. */
const PDF_INPUT_FIELDS = ['name', 'timeLimit', 'memoryLimit', 'languageLimits'];

type ProblemFields = ReturnType<typeof toFields>;
type ProblemChanges = ReturnType<typeof fieldDiff>;
/** What `applyEdit` wrote: the stored problem, and whether any field changed (no change writes no revision). */
export interface EditOutcome {
  updated: ProblemDocument;
  isChanged: boolean;
}
interface ProblemEdit {
  original: ProblemDocument;
  updated: ProblemDocument;
  changes: ProblemChanges;
  isStatementRerendered: boolean;
}

/** What the edit says about the description's trust: who writes, and the trust it asks for (undefined: none). */
interface DescriptionTrustRequest {
  isWriterTrusted: boolean;
  requested: boolean | undefined;
}

/** The description's trust after this edit (see `markupTrustAfterSave`); a description left out keeps its trust. */
function descriptionTrustAfterEdit(
  fields: ProblemFields,
  original: ProblemDocument,
  { isWriterTrusted, requested }: DescriptionTrustRequest,
): boolean {
  const wasTrusted = original.isDescriptionMarkupTrusted ?? false;
  if (fields.description === undefined) return wasTrusted;
  return markupTrustAfterSave({
    isWriterTrusted,
    isTextChanged: fields.description !== original.description,
    wasTrusted,
    requested,
  });
}

/** A trust request applies to the text it was sent with, never to whatever is stored. */
function assertTrustSentWithDescription(dto: UpdateProblemDto): void {
  if (
    dto.isDescriptionMarkupTrusted !== undefined &&
    dto.description === undefined
  )
    throw new ValidationFailedError('Trust needs the description', [
      {
        field: 'isDescriptionMarkupTrusted',
        code: 'description_required',
        message: 'Send the description this trust applies to.',
      },
    ]);
}

/** Every translation rendered again for the markup `mode`, each by its own trust. */
const rerenderedTranslations = (
  translations: Problem['translations'],
  mode: Pick<Problem, 'isFullMarkup'>,
): Problem['translations'] =>
  translations.map((translation) => ({
    ...translation,
    descriptionHtml: renderField(
      translation.description,
      styleOf(mode, translation.isMarkupTrusted ?? false),
      'translations',
    ),
  }));

/** Renders into `fields` (mutating it): the description when it, its trust or the markup mode changed, and every translation (each by its own trust) when the mode flipped; true when anything was rendered. */
function renderStatementsInto(
  fields: ProblemFields,
  original: ProblemDocument,
  {
    translations,
    trust,
  }: { translations: Problem['translations']; trust: DescriptionTrustRequest },
): boolean {
  const isMarkupFlipped =
    fields.isFullMarkup !== undefined &&
    fields.isFullMarkup !== original.isFullMarkup;
  const isDescriptionChanged =
    fields.description !== undefined &&
    fields.description !== original.description;
  const isDescriptionTrusted = descriptionTrustAfterEdit(
    fields,
    original,
    trust,
  );
  const wasTrusted = original.isDescriptionMarkupTrusted ?? false;
  if (
    !isDescriptionChanged &&
    !isMarkupFlipped &&
    isDescriptionTrusted === wasTrusted
  )
    return false;
  const mode = { isFullMarkup: fields.isFullMarkup ?? original.isFullMarkup };
  fields.isDescriptionMarkupTrusted = isDescriptionTrusted;
  fields.descriptionHtml = renderField(
    fields.description ?? original.description,
    styleOf(mode, isDescriptionTrusted),
    'description',
  );
  if (isMarkupFlipped)
    fields.translations = rerenderedTranslations(translations, mode);
  return true;
}

/** Matches a stored field that still reads as `value`; a row without the field reads as its `fallback`. */
const storedAs = <Value>(value: Value | undefined, fallback: Value) =>
  (value ?? fallback) === fallback ? { $in: [fallback, null] } : value;

/** A save of the description or markup mode applies only over the text, trust and mode it was rendered from. */
function statementGuard(
  original: ProblemDocument,
  fields: ProblemFields,
): FilterQuery<Problem> {
  if (fields.description === undefined && fields.isFullMarkup === undefined)
    return {};
  const guard: FilterQuery<Problem> = {
    description: storedAs(original.description, ''),
    isDescriptionMarkupTrusted: storedAs(
      original.isDescriptionMarkupTrusted,
      false,
    ),
    isFullMarkup: storedAs(original.isFullMarkup, false),
  };
  if (fields.translations)
    guard.$and = [
      ...original.translations.map((translation) => ({
        translations: {
          $elemMatch: {
            language: translation.language,
            name: translation.name,
            description: storedAs(translation.description, ''),
            isMarkupTrusted: storedAs(translation.isMarkupTrusted, false),
          },
        },
      })),
      {
        [`translations.${original.translations.length}`]: { $exists: false },
      },
    ];
  return guard;
}

/** Stable code (and log prefix) of a rename whose save failed and whose data could not be put back: the problem cannot be judged until an operator moves the directory to the stored code. */
export const RENAME_DATA_STRANDED = 'rename_data_stranded';

/** The 500 the editor sees, naming the stored code (null: the problem could not be read or is gone) and where the data is. */
function strandedDataError(
  oldCode: string,
  movedCode: string,
  storedCode: string | null,
): AppError {
  return new AppError(
    RENAME_DATA_STRANDED,
    500,
    `${RENAME_DATA_STRANDED}: renaming problem ${oldCode} to ${movedCode} failed and its test data could not be moved back. ` +
      `Stored code: ${storedCode ?? 'unknown (the problem could not be read or is gone)'}; test data directory: <problem data root>/${movedCode}/. ` +
      'The problem cannot be judged until that directory is renamed to the stored code.',
  );
}

@Injectable()
export class ProblemEditingService {
  private readonly logger = new Logger(ProblemEditingService.name);

  constructor(
    private readonly repository: ProblemsRepository,
    private readonly revisions: RevisionsRepository,
    private readonly problems: ProblemsService,
    private readonly policy: ProblemEditPolicyService,
    private readonly languages: LanguagesQuerier,
    private readonly events: ProblemEvents,
    private readonly dataFiles: ProblemDataFilesService,
    private readonly discord: DiscordWebhooksService,
    private readonly quota: QuotaService,
    private readonly organizationRules: OrganizationProblemRules,
    private readonly storage: ProblemStorageQuota,
  ) {}

  /** `organization`: an organization create (`POST /organizations/:slug/problems`), which sets the organization fields itself and needs the code prefix. */
  async create(
    auth: AuthContext,
    dto: CreateProblemDto,
    mode: 'create' | 'suggest',
    organization: CreationTarget | null = null,
  ): Promise<ProblemDetailResponse> {
    const { principal } = auth;
    const fields = toFields(dto);
    if (organization) {
      assertOrganizationCodePrefix(
        principal,
        dto.code,
        organization.codePrefix,
      );
      fields.organizations = [organization.id];
      fields.isOrganizationPrivate = true;
    }
    this.policy.assertCreateGates(principal, dto, fields, organization);
    await this.policy.assertReferences(dto);
    await assertCodeAvailable(this.repository, this.dataFiles, dto.code);
    // Validation is done: spend now, refund if the insert fails (a taken code included).
    const problem = await this.quota.charged(
      chargedOrganization(principal, fields),
      { kind: 'problem', userId: principal.userId, ref: dto.code },
      () => this.insert(principal, fields, mode),
    );
    await this.revisions.append({
      entity: 'problem',
      entityId: problem._id,
      action: mode,
      userId: principal.userId,
      changes: fieldDiff({}, withoutRenderedHtml(problem.toJSON())),
      comment: 'Created on site',
    });
    if (mode === 'suggest' || problem.isOrganizationPrivate)
      await this.discord.announceNewProblem(problem, mode, principal.username);
    return this.problems.detail(
      principal,
      problem.code,
      BASE_STATEMENT_LANGUAGE,
    );
  }

  private insert(
    principal: Principal,
    fields: ProblemFields,
    mode: 'create' | 'suggest',
  ): Promise<ProblemDocument> {
    const isDescriptionMarkupTrusted = isTrustedMarkupWriter(principal);
    return withCodeTaken(() =>
      this.repository.create({
        ...fields,
        isDescriptionMarkupTrusted,
        descriptionHtml: renderField(
          fields.description ?? '',
          styleOf(
            { isFullMarkup: fields.isFullMarkup ?? false },
            isDescriptionMarkupTrusted,
          ),
          'description',
        ),
        date: fields.date ?? new Date(),
        allowedLanguages:
          fields.allowedLanguages ??
          this.languages.includedInProblems().map((language) => language._id),
        ...(mode === 'suggest'
          ? { suggester: principal.userId, isPublic: false }
          : {
              curators: unique([...(fields.curators ?? []), principal.userId]),
            }),
      }),
    );
  }

  async edit(
    auth: AuthContext,
    code: string,
    dto: UpdateProblemDto,
  ): Promise<ProblemDetailResponse> {
    const { principal } = auth;
    const { updated } = await this.applyEdit(principal, code, dto);
    return this.problems.detail(
      principal,
      updated.code,
      BASE_STATEMENT_LANGUAGE,
    );
  }

  /** The whole PATCH except the response: gates, write, revision (`changeMessage` as its comment) and change events. */
  async applyEdit(
    principal: Principal,
    code: string,
    dto: UpdateProblemDto,
  ): Promise<EditOutcome> {
    assertTrustSentWithDescription(dto);
    const { changeMessage, isDescriptionMarkupTrusted, ...problemDto } = dto;
    const original = await this.policy.editableProblem(principal, code);
    const originalJson = original.toJSON() as unknown as Record<
      string,
      unknown
    >;
    const fields = toFields(problemDto);
    const waived = await this.organizationRules.forEdit(
      principal,
      original,
      fields,
    );
    this.policy.assertFieldGates(principal, problemDto, fields, {
      baseline: originalJson,
      waived,
    });
    await this.policy.assertReferences(problemDto);
    await this.assertDataDirectoryFree(fields, original);
    const isStatementRerendered = renderStatementsInto(fields, original, {
      translations: originalJson.translations as Problem['translations'],
      trust: {
        isWriterTrusted: isTrustedMarkupWriter(principal),
        requested: isDescriptionMarkupTrusted,
      },
    });
    const updated = await this.save(principal, original, fields);
    const changes = fieldDiff(
      withoutRenderedHtml(originalJson),
      withoutRenderedHtml(updated.toJSON()),
    );
    const isChanged = Object.keys(changes).length > 0;
    if (isChanged)
      await this.recordRevisionAndEmitEvents(
        principal,
        { original, updated, changes, isStatementRerendered },
        changeMessage?.trim() || DEFAULT_EDIT_COMMENT,
      );
    return { updated, isChanged };
  }

  /** Saves and reads the problem back. A code change moves the data directory first, under the data locks of both codes (see `withRenameLocks`), then saves: a taken or failed move saves nothing and a failed save puts the directory back where the stored code says, so judges always find the data at the stored code. */
  private async save(
    principal: Principal,
    original: ProblemDocument,
    fields: ProblemFields,
  ): Promise<ProblemDocument> {
    const newCode = fields.code;
    if (newCode !== undefined && newCode !== original.code)
      await this.dataFiles.withRenameLocks(original.code, newCode, async () => {
        await assertNoDataDirectory(this.dataFiles, newCode);
        await this.dataFiles.rename(original.code, newCode);
        try {
          await this.saveCharged(principal, original, fields);
        } catch (error) {
          await this.restoreDataDirectory(original, newCode, error);
          throw error;
        }
      });
    else await this.saveCharged(principal, original, fields);
    const updated = await this.repository.findById(original._id);
    if (!updated) throw new AppError('not_found', 404, 'No such problem');
    return updated;
  }

  /** A save that threw may still have landed (a lost reply): the directory goes back only while the stored code is still the old one, a soft-deleted problem included (a delete takes no data lock and a restore must find its data). When it cannot be made to match the stored code, the edit fails loudly (`strandedDataError`). */
  private async restoreDataDirectory(
    original: ProblemDocument,
    movedCode: string,
    saveError: unknown,
  ): Promise<void> {
    let storedCode: string | null = null;
    try {
      storedCode =
        (await this.repository.findIncludingDeleted(original._id))?.code ??
        null;
      if (storedCode === movedCode) return;
      if (storedCode !== original.code)
        throw new Error(`the stored code is ${storedCode ?? 'missing'}`);
      await this.dataFiles.rename(movedCode, original.code);
    } catch (restoreError) {
      const error = strandedDataError(original.code, movedCode, storedCode);
      this.logger.error(
        `${error.message} Save: ${(saveError as Error).message}; move back: ${(restoreError as Error).message}`,
      );
      throw error;
    }
  }

  /** A move into an organization (see `newlyChargedOrganization`) pays the problem credit like a create, refunded when the save fails; a new charged organization must fit the problem's bytes. */
  private async saveCharged(
    principal: Principal,
    original: ProblemDocument,
    fields: ProblemFields,
  ): Promise<void> {
    await this.storage.assertMoveFits(principal, original, fields);
    const charged = newlyChargedOrganization(
      principal,
      problemChargeSubject(original),
      fields,
    );
    await this.quota.charged(
      charged,
      { kind: 'problem', userId: principal.userId, ref: original.code },
      () =>
        withCodeTaken(() => this.guardedUpdate(principal, original, fields)),
    );
  }

  /** Saves only while what the edit was checked against or rendered from is still stored, else 409. A holder of `judge.change_public_visibility` may publish anyway, so their flag edits never conflict. */
  private async guardedUpdate(
    principal: Principal,
    original: ProblemDocument,
    fields: ProblemFields,
  ): Promise<void> {
    const guard: FilterQuery<Problem> = statementGuard(original, fields);
    // Two concurrent edits must not combine into a site publish that neither may make alone.
    if (
      (fields.isPublic !== undefined ||
        fields.isOrganizationPrivate !== undefined) &&
      !hasPermission(principal, 'judge.change_public_visibility')
    )
      Object.assign(guard, {
        isPublic: original.isPublic,
        isOrganizationPrivate: original.isOrganizationPrivate,
      });
    // Another rename may have won the lock first: write only over the code the directory move started from.
    if (fields.code !== undefined && fields.code !== original.code)
      guard.code = original.code;
    const isSaved = await this.repository.update(original._id, fields, guard);
    if (!isSaved && Object.keys(guard).length > 0)
      throw new AppError(
        'conflict',
        409,
        'The problem changed meanwhile; reload and save again',
      );
  }

  /** A rename must not adopt the leftover test data directory of a deleted problem. */
  private async assertDataDirectoryFree(
    fields: ProblemFields,
    original: ProblemDocument,
  ): Promise<void> {
    const newCode = fields.code;
    if (newCode !== undefined && newCode !== original.code)
      await assertCodeAvailable(this.repository, this.dataFiles, newCode);
  }

  private async recordRevisionAndEmitEvents(
    principal: Principal,
    edit: ProblemEdit,
    comment: string,
  ): Promise<void> {
    await this.revisions.append({
      entity: 'problem',
      entityId: edit.original._id,
      action: 'edit',
      userId: principal.userId,
      changes: edit.changes,
      comment,
    });
    this.emitChangeEvents(edit);
  }

  /** In this order: rename, rescore, publicity, statement (the PDF shows the name and limits too). */
  private emitChangeEvents({
    original,
    updated,
    changes,
    isStatementRerendered,
  }: ProblemEdit): void {
    if ('code' in changes)
      this.events.emit('codeRenamed', original.code, updated.code);
    if (RESCORE_FIELDS.some((field) => field in changes))
      this.events.emit('pointsChanged', original._id);
    if ('isPublic' in changes)
      this.events.emit(
        'publicityChanged',
        original._id,
        updated.suggester === null ? null : uuidStr(updated.suggester),
      );
    if (
      isStatementRerendered ||
      PDF_INPUT_FIELDS.some((field) => field in changes)
    )
      this.events.emit('statementChanged', original._id);
  }
}
