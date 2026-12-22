/** Changes of administrators and removals of members run one at a time, site-wide. */
export const ORGANIZATION_ADMIN_LOCK_SECONDS = 10;
/** Each holder needs the lock for a few short writes, so the next one waits for it. */
export const ORGANIZATION_ADMIN_WAIT_SECONDS = 5;

/** Join requests per user (new; legacy had none). A refused duplicate gives its hit back. */
export const JOIN_REQUEST_LIMIT = 5;
export const JOIN_REQUEST_WINDOW_SECONDS = 60 * 60;
/** Member additions of one organization (approvals, joins, signups) run one at a time against `slots`; a parallel approval is a 409 at once. */
export const MEMBER_SLOTS_LOCK_SECONDS = 10;
/** A join or signup waits for the lock this long: each holder keeps it for one count and one write. */
export const MEMBER_SLOTS_WAIT_SECONDS = 5;
/** `about` changes per user over every organization they administer (new; legacy had none), as many as profile `about` changes; a body the renderer refuses spends its hit too. */
export const ORGANIZATION_ABOUT_LIMIT = 20;
export const ORGANIZATION_ABOUT_WINDOW_SECONDS = 5 * 60;
