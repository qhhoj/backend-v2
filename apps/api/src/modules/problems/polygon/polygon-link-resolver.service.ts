import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import type Redis from 'ioredis';
import type { AuthContext } from '@libs/auth';
import {
  newLockToken,
  RateLimitService,
  REDIS,
  releaseLock,
  tryLock,
} from '@libs/common';
import { newId } from '@libs/database';
import {
  latestPackageOf,
  linkTokenOfPackage,
  newestReadyPackageId,
  parsePolygonLink,
  ARCHIVE_MAX_BYTES,
  PolygonClient,
  ProblemDataFilesService,
  statementLanguagesOf,
  statementTitleOf,
  XmlError,
  ZipError,
} from '@libs/problems';
import type {
  PolygonPackageInfo,
  PolygonProblem,
  ReadyPackage,
} from '@libs/problems';
import { ProblemAccess } from '../core/problem-access';
import {
  POLYGON_LINK_LIMIT,
  POLYGON_LINK_WINDOW_SECONDS,
} from '../core/rate-limits';
import { PolygonProblemResponse } from './dto/polygon-problem.response';
import {
  alreadyLinked,
  askPolygon,
  linkBeingChecked,
  linkedToDeleted,
  linkInvalid,
  linkRefused,
  noPackage,
  packageNotReady,
} from './polygon-errors';
import { PolygonLinksRepository } from './polygon-links.repository';

/** A pasted link that passed every check: the problem and the READY package (full or standard) an import takes. */
export interface ResolvedLink {
  problem: PolygonProblem;
  latest: ReadyPackage;
}

/** The token of a problem never changes, so the one read from its package is kept a week (as a digest, never the token). */
const TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Kept instead of a digest for a package without a token; short, since a new package may have one. */
const NO_TOKEN = 'none';
const NO_TOKEN_TTL_SECONDS = 10 * 60;
const tokenKey = (polygonId: number) => `polygon:link-token:${polygonId}`;
/** One download per problem at a time for its first check: impatient clicks never start parallel downloads of up to 512 MiB. The lock outlives the client's idle timeout. */
const CHECK_LOCK_SECONDS = 15 * 60;
const checkLockKey = (polygonId: number) =>
  `polygon:link-token-check:${polygonId}`;
const digestOf = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/**
 * Turns a pasted problem link into a Polygon problem the user may import. The link's `p…` token is the permission:
 * Polygon's API never returns it, but every package's problem.xml records it in `<problem url>`.
 */
@Injectable()
export class PolygonLinkResolver {
  constructor(
    private readonly polygon: PolygonClient,
    private readonly links: PolygonLinksRepository,
    private readonly rateLimit: RateLimitService,
    private readonly dataFiles: ProblemDataFilesService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** The import wizard's preview: the checks of `resolve` plus the statement title and languages. `code` is the problem being re-linked, which may already hold this link. */
  async preview(
    auth: AuthContext,
    text: string,
    code: string | null = null,
  ): Promise<PolygonProblemResponse> {
    const { problem, latest } = await this.resolve(auth, text, code);
    const statements = await askPolygon(() =>
      this.polygon.statements(problem.id),
    );
    return {
      id: problem.id,
      name: problem.name,
      owner: problem.owner,
      title: statementTitleOf(statements),
      statements: statementLanguagesOf(statements),
      revision: problem.revision,
      modified: Boolean(problem.modified),
      latestPackage: latest,
    };
  }

  /**
   * Malformed (400) → per-user limit → shared with the account and token matches (one 404 for both) → not linked to
   * another problem than `code` → newest package READY. The link is never logged or stored.
   */
  async resolve(
    auth: AuthContext,
    text: string,
    code: string | null,
  ): Promise<ResolvedLink> {
    const link = parsePolygonLink(text);
    if (!link) throw linkInvalid();
    await this.rateLimit.reserve(
      [`polygon-link:user:${auth.principal.userId}`],
      POLYGON_LINK_LIMIT,
      POLYGON_LINK_WINDOW_SECONDS,
    );
    const problem = await askPolygon(() =>
      this.polygon.problemNamed(link.owner, link.name),
    );
    if (!problem) throw linkRefused();
    const packages = await askPolygon(() => this.polygon.packages(problem.id));
    await this.verifyToken(problem.id, link.token, packages);
    await this.assertNotLinked(auth, problem.id, code);
    return { problem, latest: readyPackage(problem.id, packages) };
  }

  /** The digest of the token read once per problem is cached, so a later check (or a wrong guess) downloads nothing. */
  private async verifyToken(
    polygonId: number,
    token: string,
    packages: PolygonPackageInfo[],
  ): Promise<void> {
    const known =
      (await this.redis.get(tokenKey(polygonId))) ??
      (await this.readTokenDigest(polygonId, packages));
    if (known !== digestOf(token)) throw linkRefused();
  }

  /** Caches what the newest READY package records, one download per problem at a time. Without such a package it is refused, without Polygon's comment: the token is not checked yet. */
  private async readTokenDigest(
    polygonId: number,
    packages: PolygonPackageInfo[],
  ): Promise<string> {
    const packageId = newestReadyPackageId(packages);
    if (packageId === null)
      throw packages.length
        ? packageNotReady(polygonId, packages, { tokenChecked: false })
        : noPackage();
    const lock = checkLockKey(polygonId);
    const lockToken = newLockToken();
    if (!(await tryLock(this.redis, lock, lockToken, CHECK_LOCK_SECONDS)))
      throw linkBeingChecked();
    try {
      const actual = await this.tokenInPackage(polygonId, packageId);
      const digest = actual === null ? NO_TOKEN : digestOf(actual);
      await this.redis.set(
        tokenKey(polygonId),
        digest,
        'EX',
        actual === null ? NO_TOKEN_TTL_SECONDS : TOKEN_TTL_SECONDS,
      );
      return digest;
    } finally {
      await releaseLock(this.redis, lock, lockToken);
    }
  }

  /** The standard variant exists for every package; only problem.xml is read, and the zip is removed at once. */
  private async tokenInPackage(
    problemId: number,
    packageId: number,
  ): Promise<string | null> {
    const path = await this.dataFiles.importPackagePath(`link-${newId()}`);
    try {
      await askPolygon(() =>
        this.polygon.downloadPackage({ problemId, packageId }, path, {
          maxBytes: ARCHIVE_MAX_BYTES,
          type: 'standard',
        }),
      );
      return await linkTokenOfPackage(path);
    } catch (error) {
      if (error instanceof ZipError || error instanceof XmlError) return null;
      throw error;
    } finally {
      await rm(path, { force: true });
    }
  }

  /** One QHHOJ problem per Polygon problem; re-linking the same problem (an update import into `code`) is allowed. */
  private async assertNotLinked(
    auth: AuthContext,
    polygonId: number,
    code: string | null,
  ): Promise<void> {
    const linked = await this.links.linkedTo(polygonId);
    if (!linked || linked.code === code) return;
    const canEdit = ProblemAccess.canEdit(
      auth.principal,
      ProblemAccess.accessView(linked),
    );
    const shownCode = canEdit ? linked.code : null;
    throw linked.deletedAt
      ? linkedToDeleted(polygonId, shownCode)
      : alreadyLinked(polygonId, shownCode);
  }
}

/** The newest package must be READY, full or standard (be#47): a newer build still running or failed is never skipped. Called once the link is known good (its token checked, or the problem already linked). */
export function readyPackage(
  polygonId: number,
  packages: PolygonPackageInfo[],
): ReadyPackage {
  const latest = latestPackageOf(packages);
  if (latest.state !== 'READY' || latest.id === null || latest.type === null)
    throw packageNotReady(polygonId, packages, { tokenChecked: true });
  return latest as ReadyPackage;
}
