/**
 * Comments per user. A failed write gives its hit back, but a body that the
 * renderer refuses does not.
 */
export const COMMENT_LIMIT = 10;
export const COMMENT_WINDOW_SECONDS = 5 * 60;
/**
 * Every accepted edit stores a revision with both bodies, so edits are limited.
 * A body that the renderer refuses still spends its hit.
 */
export const EDIT_LIMIT = 20;
export const EDIT_WINDOW_SECONDS = 5 * 60;
/** Markdown previews per user: generous, the composer previews as the user types (debounced). */
export const PREVIEW_LIMIT = 30;
export const PREVIEW_WINDOW_SECONDS = 60;
/** Reports per user (new). */
export const REPORT_LIMIT = 10;
export const REPORT_WINDOW_SECONDS = 60 * 60;
