/** The largest file one request may carry. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/**
 * File-only submissions, under the media root: `<dir>/<problem code>/<user id>/<random>.<extension>`.
 * The api writes them, the bridge reads them.
 */
export const SUBMISSION_FILE_DIR = 'submission_file';
