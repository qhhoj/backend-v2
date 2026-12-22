import { AppError, issueError } from '@libs/common';

/**
 * Builds one feature's refusals. The snake_case `issues[0].code` is stable, so
 * the SPA never matches the English message.
 */
export const refusalsOf =
  (field: string) =>
  (
    status: number,
    code: string,
    issueCode: string,
    message: string,
  ): AppError =>
    issueError(code, status, { field, code: issueCode, message });
