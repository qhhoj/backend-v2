import { hasPermission } from '@libs/auth';
import type { Principal } from '@libs/auth';

/**
 * Moderators read hidden comments, edit any comment and reply after the reply
 * window.
 */
export const moderatesComments = (principal: Principal | null): boolean =>
  principal !== null && hasPermission(principal, 'judge.change_comment');
