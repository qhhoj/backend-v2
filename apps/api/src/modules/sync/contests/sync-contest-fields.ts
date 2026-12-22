import { canonicalJson, unique } from '@libs/common';
import { orderedProblems } from '@libs/contests';
import { uuidStr } from '@libs/database';
import type { Contest, ContestProblem } from '@libs/database';
import type { UpdateContestDto } from '../../contests/editing/dto/contest-edit.dto';
import type { SyncContestDto } from './dto/sync-contest.dto';

/** Per-problem settings sync does not carry; people set them in the editor. */
type PeopleSetProblemFields = Pick<
  ContestProblem,
  'isPretested' | 'outputPrefixOverride' | 'maxSubmissions'
>;

/** The stored rows' people-set settings, by problem id. */
const peopleSetFieldsOf = (
  stored: readonly ContestProblem[],
): Map<string, PeopleSetProblemFields> =>
  new Map(
    stored.map((row) => [
      uuidStr(row.problem),
      {
        isPretested: row.isPretested,
        outputPrefixOverride: row.outputPrefixOverride,
        maxSubmissions: row.maxSubmissions,
      },
    ]),
  );

/**
 * A PUT replaces, so omitted fields return to their defaults and a resend
 * compares equal. Kept problems keep the settings that people set.
 */
export function toEditDto(
  dto: SyncContestDto,
  problemIds: ReadonlyMap<string, string>,
  storedProblems: readonly ContestProblem[] = [],
): UpdateContestDto {
  const peopleSet = peopleSetFieldsOf(storedProblems);
  return {
    name: dto.name,
    description: dto.description ?? '',
    startTime: dto.startTime,
    endTime: dto.endTime,
    timeLimit: dto.timeLimit ?? null,
    frozenLastMinutes: dto.frozenLastMinutes ?? 0,
    formatName: dto.formatName ?? 'default',
    formatConfig: dto.formatConfig ?? {},
    problems: dto.problems.map((entry) => {
      const problem = problemIds.get(entry.code)!;
      return {
        problem,
        points: entry.points,
        partial: entry.partial ?? true,
        ...peopleSet.get(problem),
      };
    }),
  };
}

type SyncedFields = Pick<
  Contest,
  | 'name'
  | 'description'
  | 'startTime'
  | 'endTime'
  | 'timeLimit'
  | 'frozenLastMinutes'
  | 'formatName'
  | 'formatConfig'
  | 'problems'
>;

/**
 * The fields sync controls, in a shape where equal contests compare equal
 * however dates, ids and config keys are spelled.
 */
export const comparableOf = (contest: SyncedFields) => ({
  name: contest.name,
  description: contest.description,
  startTime: contest.startTime.getTime(),
  endTime: contest.endTime.getTime(),
  timeLimit: contest.timeLimit,
  frozenLastMinutes: contest.frozenLastMinutes,
  formatName: contest.formatName,
  formatConfig: canonicalJson(contest.formatConfig),
  problems: orderedProblems(contest).map((entry) => [
    uuidStr(entry.problem),
    entry.points,
    entry.partial,
  ]),
});

export const isSameSyncedContest = (
  left: SyncedFields,
  right: SyncedFields,
): boolean =>
  JSON.stringify(comparableOf(left)) === JSON.stringify(comparableOf(right));

/** A person made it visible, or it has started: sync may then only change participants. */
export const isFrozenForSync = (
  contest: Pick<Contest, 'isVisible' | 'startTime'>,
  now: Date,
): boolean => contest.isVisible || contest.startTime <= now;

export const uniqueCodes = (dto: SyncContestDto): string[] =>
  unique(dto.problems.map((entry) => entry.code));
