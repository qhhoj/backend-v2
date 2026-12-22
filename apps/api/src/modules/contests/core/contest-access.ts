import { hasPermission } from '@libs/auth';
import type { Permission, Principal } from '@libs/auth';
import {
  contestPhase,
  hasParticipationEnded,
  isFrozen,
  isFrozenFor,
  SPECTATE,
} from '@libs/contests';
import type { ContestTimes, ParticipationTimes } from '@libs/contests';
import { uuidStr } from '@libs/database';
import type { Contest, ScoreboardVisibility } from '@libs/database';
import type { FilterQuery } from 'mongoose';

export interface ContestAccessView extends ContestTimes {
  isVisible: boolean;
  isPrivate: boolean;
  isOrganizationPrivate: boolean;
  organizations: string[];
  privateContestants: string[];
  authors: string[];
  curators: string[];
  testers: string[];
  viewContestScoreboard: string[];
  balloonStaff: string[];
  scoreboardVisibility: ScoreboardVisibility;
  showSubmissionList: boolean;
}

/** What only the viewer's participations tell (`ContestViewerService`). */
export interface ViewerFacts {
  /** Legacy `is_in_contest`: the current participation is in this contest, which has started (or the viewer spectates). */
  inContest: boolean;
  /** Legacy `has_completed_contest`: the viewer's live participation has ended. */
  completedLive: boolean;
}
export const NO_FACTS: ViewerFacts = { inContest: false, completedLive: false };

/** Plain-string view of a contest document (UUID arrays on hydrated documents are buffers under `.map`). */
function accessView(contest: Contest): ContestAccessView {
  const ids = (values: readonly string[] | undefined) =>
    (values ?? []).map(uuidStr);
  return {
    isVisible: contest.isVisible,
    isPrivate: contest.isPrivate,
    isOrganizationPrivate: contest.isOrganizationPrivate,
    organizations: ids(contest.organizations),
    privateContestants: ids(contest.privateContestants),
    authors: ids(contest.authors),
    curators: ids(contest.curators),
    testers: ids(contest.testers),
    viewContestScoreboard: ids(contest.viewContestScoreboard),
    balloonStaff: ids(contest.balloonStaff),
    scoreboardVisibility: contest.scoreboardVisibility,
    showSubmissionList: contest.showSubmissionList,
    startTime: contest.startTime,
    endTime: contest.endTime,
    timeLimit: contest.timeLimit,
    frozenLastMinutes: contest.frozenLastMinutes,
    formatName: contest.formatName,
  };
}

const has = (principal: Principal | null, permission: Permission) =>
  principal !== null && hasPermission(principal, permission);
/** Legacy `editor_ids`: authors and curators. */
const isEditor = (principal: Principal | null, contest: ContestAccessView) =>
  principal !== null &&
  (contest.authors.includes(principal.userId) ||
    contest.curators.includes(principal.userId));
const isTester = (principal: Principal | null, contest: ContestAccessView) =>
  principal !== null && contest.testers.includes(principal.userId);
/** A spectator row (virtual −1) keeps its user in the contest while they are on its staff lists (`isEditor`, `isTester`), or when it continues their own live run that has ended (`hasEndedLiveRow`: a contestant whose time ran out; a registration or a running live row does not count). */
const keepsSpectating = (
  principal: Principal | null,
  contest: ContestAccessView,
  hasEndedLiveRow: boolean,
) =>
  hasEndedLiveRow ||
  isEditor(principal, contest) ||
  isTester(principal, contest);
const seesEveryContest = (principal: Principal | null) =>
  has(principal, 'judge.see_private_contest') ||
  has(principal, 'judge.edit_all_contest');

/** Authors, curators and whoever edits every contest. Unlike `canEdit`, an author needs no `judge.edit_own_contest`. */
const isEditorOrSiteEditor = (
  principal: Principal | null,
  contest: ContestAccessView,
) => isEditor(principal, contest) || has(principal, 'judge.edit_all_contest');
/** `isEditorOrSiteEditor` or a tester: the people a contest's own rules never close anything to. */
const isContestStaff = (
  principal: Principal | null,
  contest: ContestAccessView,
) => isEditorOrSiteEditor(principal, contest) || isTester(principal, contest);

/** Legacy `is_editable_by`. */
const canEdit = (principal: Principal | null, contest: ContestAccessView) =>
  has(principal, 'judge.edit_all_contest') ||
  (has(principal, 'judge.edit_own_contest') && isEditor(principal, contest));

/** Mongo filter with exactly `canEdit`'s semantics; null edits nothing, `{}` everything. */
function editableFilter(
  principal: Principal | null,
): FilterQuery<Contest> | null {
  if (has(principal, 'judge.edit_all_contest')) return {};
  if (!principal || !has(principal, 'judge.edit_own_contest')) return null;
  return editorOfFilter(principal.userId);
}

/** Mongo filter with `isEditor`'s semantics: the contests the user authors or curates. */
function editorOfFilter(userId: string): { $or: FilterQuery<Contest>[] } {
  return { $or: [{ authors: userId }, { curators: userId }] };
}

/** The balloon screen: editors, and balloon volunteers (`balloonStaff`) the editors listed. Whether the contest has balloons on is the caller's check. */
const canViewBalloons = (
  principal: Principal | null,
  contest: ContestAccessView,
) =>
  canEdit(principal, contest) ||
  (principal !== null && contest.balloonStaff.includes(principal.userId));

/** Seen regardless of visibility: whoever sees every contest, edits it or tests it. */
const isInsider = (principal: Principal, contest: ContestAccessView) =>
  seesEveryContest(principal) ||
  isEditor(principal, contest) ||
  isTester(principal, contest);

/** Staff roles the editors listed by name: they see a visible private contest. */
const isListedStaff = (userId: string, contest: ContestAccessView) =>
  contest.viewContestScoreboard.includes(userId) ||
  contest.balloonStaff.includes(userId);

/** Whether a signed-in user passes the organization and private-list gates of a visible contest. */
function isInvited(principal: Principal, contest: ContestAccessView): boolean {
  const inOrganization = contest.organizations.some((organizationId) =>
    principal.organizationIds.includes(organizationId),
  );
  const listed = contest.privateContestants.includes(principal.userId);
  return (
    (!contest.isOrganizationPrivate || inOrganization) &&
    (!contest.isPrivate || listed)
  );
}

/** Legacy `access_check`. */
function canSee(
  principal: Principal | null,
  contest: ContestAccessView,
): boolean {
  if (!principal)
    return (
      contest.isVisible && !contest.isPrivate && !contest.isOrganizationPrivate
    );
  if (isInsider(principal, contest)) return true;
  if (!contest.isVisible) return false;
  if (!contest.isPrivate && !contest.isOrganizationPrivate) return true;
  return (
    isListedStaff(principal.userId, contest) || isInvited(principal, contest)
  );
}

/** On the contest's ban list; a superuser is never held back by it. */
function isBannedFrom(
  principal: Principal,
  contest: Pick<Contest, 'bannedUsers'>,
): boolean {
  return (
    !principal.isSuperuser &&
    contest.bannedUsers.map(uuidStr).includes(principal.userId)
  );
}

/** Whether a user who sees the contest may also take part in it: staff listed only to watch a private contest (`isListedStaff`) are not contestants unless invited. */
function canCompete(principal: Principal, contest: ContestAccessView): boolean {
  return isInsider(principal, contest) || isInvited(principal, contest);
}

/**
 * Whether the participation the user's pointer names still holds them in its contest. `live` is their live row there;
 * only a spectator row needs it.
 */
function countsAsCurrent(
  principal: Principal,
  contest: Contest,
  rows: { current: ParticipationTimes; live: ParticipationTimes | null },
  now: Date,
): boolean {
  const { current, live } = rows;
  const view = accessView(contest);
  if (
    hasParticipationEnded(contest, current, now) ||
    !canSee(principal, view) ||
    isBannedFrom(principal, contest)
  )
    return false;
  if (current.virtual !== SPECTATE) return canCompete(principal, view);
  return keepsSpectating(
    principal,
    view,
    live !== null && hasParticipationEnded(contest, live, now),
  );
}

/** Mongo filter with exactly `canSee`'s semantics (legacy `get_visible_contests`), for lists. */
function visibleFilter(principal: Principal | null): FilterQuery<Contest> {
  if (!principal)
    return { isVisible: true, isPrivate: false, isOrganizationPrivate: false };
  if (seesEveryContest(principal)) return {};
  const { userId, organizationIds } = principal;
  return {
    $or: [
      {
        isVisible: true,
        $or: [
          { viewContestScoreboard: userId },
          { balloonStaff: userId },
          { isPrivate: false, isOrganizationPrivate: false },
          {
            isPrivate: true,
            isOrganizationPrivate: false,
            privateContestants: userId,
          },
          {
            isPrivate: false,
            isOrganizationPrivate: true,
            organizations: { $in: organizationIds },
          },
          {
            isPrivate: true,
            isOrganizationPrivate: true,
            organizations: { $in: organizationIds },
            privateContestants: userId,
          },
        ],
      },
      { authors: userId },
      { curators: userId },
      { testers: userId },
    ],
  };
}

/** Whether the viewer may see the board of one contest, by its scoreboard visibility and the viewer's roles. */
function boardVisible(
  principal: Principal | null,
  contest: ContestAccessView,
  now: Date,
): boolean {
  if (seesEveryContest(principal)) return true;
  if (
    principal &&
    (isEditor(principal, contest) ||
      contest.viewContestScoreboard.includes(principal.userId))
  )
    return true;
  const { scoreboardVisibility } = contest;
  if (scoreboardVisibility === 'V') return contest.startTime <= now;
  if (scoreboardVisibility === 'C' || scoreboardVisibility === 'P')
    return contest.endTime < now;
  return false;
}

/** Whether the viewer may read results derived from the board (ranks, performances, ratings): visible to them and not frozen for them. */
function boardReadable(
  principal: Principal | null,
  contest: ContestAccessView,
  now: Date,
): boolean {
  return (
    boardVisible(principal, contest, now) &&
    !isFrozenFor(contest, now, canEdit(principal, contest))
  );
}

/** Legacy `show_scoreboard`. */
function showScoreboard(contest: ContestAccessView, now: Date): boolean {
  const phase = contestPhase(contest, now);
  if (contest.scoreboardVisibility === 'H' || phase === 'upcoming')
    return false;
  return !(
    ['C', 'P'].includes(contest.scoreboardVisibility) && phase !== 'ended'
  );
}

/** Legacy `can_see_full_scoreboard`. */
function canSeeFullScoreboard(
  principal: Principal | null,
  contest: ContestAccessView,
  now: Date,
  facts: ViewerFacts,
): boolean {
  if (showScoreboard(contest, now)) return true;
  if (!principal) return false;
  if (seesEveryContest(principal) || isEditor(principal, contest)) return true;
  if (contest.viewContestScoreboard.includes(principal.userId)) return true;
  return contest.scoreboardVisibility === 'P' && facts.completedLive;
}

/** Legacy `can_see_own_scoreboard`. */
function canSeeOwnScoreboard(
  principal: Principal | null,
  contest: ContestAccessView,
  now: Date,
  facts: ViewerFacts,
): boolean {
  if (canSeeFullScoreboard(principal, contest, now, facts)) return true;
  if (contestPhase(contest, now) === 'upcoming') return false;
  return showScoreboard(contest, now) || facts.inContest || facts.completedLive;
}

/** Legacy `can_see_full_submission_list`: never during a freeze for non-editors (legacy's own comment: the list has no freeze logic). */
function canSeeFullSubmissionList(
  principal: Principal | null,
  contest: ContestAccessView,
  now: Date,
  facts: ViewerFacts,
): boolean {
  if (!canSeeFullScoreboard(principal, contest, now, facts)) return false;
  if (isEditorOrSiteEditor(principal, contest)) return true;
  if (isFrozen(contest, now)) return false;
  return contestPhase(contest, now) === 'ended' || contest.showSubmissionList;
}

/** Problems show to whoever is in the contest, edits or tests it, and to everyone once it ended. */
function isProblemListOpen(
  principal: Principal | null,
  contest: ContestAccessView,
  facts: ViewerFacts,
  now: Date,
): boolean {
  return (
    facts.inContest ||
    isContestStaff(principal, contest) ||
    contestPhase(contest, now) === 'ended'
  );
}

/** Before the start only the contest's authors, curators, editors and testers learn its problem set; the ranking and the statistics leave it out for everyone else. */
function hidesProblemsBeforeStart(
  principal: Principal | null,
  contest: ContestAccessView,
  now: Date,
): boolean {
  return (
    contestPhase(contest, now) === 'upcoming' &&
    !isEditor(principal, contest) &&
    !canEdit(principal, contest) &&
    !isTester(principal, contest)
  );
}

export const ContestAccess = {
  accessView,
  isEditor,
  isTester,
  isEditorOrSiteEditor,
  isContestStaff,
  canEdit,
  editableFilter,
  editorOfFilter,
  canViewBalloons,
  canSee,
  canCompete,
  isBannedFrom,
  countsAsCurrent,
  visibleFilter,
  boardVisible,
  boardReadable,
  showScoreboard,
  canSeeFullScoreboard,
  canSeeOwnScoreboard,
  canSeeFullSubmissionList,
  isProblemListOpen,
  hidesProblemsBeforeStart,
};
