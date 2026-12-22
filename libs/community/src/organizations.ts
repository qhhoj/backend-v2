/**
 * The weight step and the number of member scores that count towards an
 * organization's points.
 */
export const ORGANIZATION_PP_STEP = 0.95;
export const ORGANIZATION_PP_ENTRIES = 100;
/** Open organizations that a user may join. Private ones are not capped. */
export const MAX_OPEN_ORGANIZATIONS = 3;
/**
 * Admin roles per user, unless the acting user has `judge.spam_organization`.
 */
export const ORGANIZATION_ADMIN_LIMIT = 3;
/** New admins join this group when it exists. */
export const ORGANIZATION_ADMIN_GROUP = 'Org Admin';
/** The short name is shown beside users in contests. */
export const SHORT_NAME_LENGTH = 20;
/**
 * Letters and digits of a slug kept in the code prefix: codes are at most 32
 * characters, so 8 stay free after the `_`.
 */
export const CODE_PREFIX_SLUG_LENGTH = 23;
/**
 * The prefix that an organization's problem codes start with, such as
 * `thptdemo_` for the slug `thpt-demo`.
 */
export function organizationCodePrefix(slug: string): string {
  const letters = slug.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${letters.slice(0, CODE_PREFIX_SLUG_LENGTH)}_`;
}

/**
 * The members of an organization, listed or not. A signup is one from its
 * activation on, so an account that nobody confirmed takes no place.
 */
export const membersOf = (organizationId: string) => ({
  organizations: organizationId,
  $nor: [{ isActive: false, lastLogin: null }],
});

export function organizationPoints(memberPoints: readonly number[]): number {
  return memberPoints
    .filter((points) => points > 0)
    .sort((left, right) => right - left)
    .slice(0, ORGANIZATION_PP_ENTRIES)
    .reduce(
      (sum, points, rank) => sum + ORGANIZATION_PP_STEP ** rank * points,
      0,
    );
}
