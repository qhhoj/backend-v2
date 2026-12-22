import { Injectable } from '@nestjs/common';
import { PrincipalService, SessionService, UsersRepository } from '@libs/auth';
import type { Principal, UserDocument } from '@libs/auth';
import { AppError } from '@libs/common';
import { RevisionsRepository } from '../../shared/revisions.repository';
import {
  AccountBans,
  activeAfterUnban,
  CONTEST_CHEATING_BAN_REASON,
} from './account-bans.service';
import { assertHoldsRightsOf } from '../editing/editable-target';

@Injectable()
export class UserModerationService {
  constructor(
    private readonly users: UsersRepository,
    private readonly sessions: SessionService,
    private readonly revisions: RevisionsRepository,
    private readonly bans: AccountBans,
    private readonly principals: PrincipalService,
  ) {}

  /** Legacy `Profile.ban_user` (`AccountBans.ban`). Audit-logged as a `user` revision. */
  async ban(
    principal: Principal,
    username: string,
    reason: string,
  ): Promise<void> {
    if (reason === CONTEST_CHEATING_BAN_REASON)
      throw new AppError('validation_failed', 400, 'Reserved ban reason', {
        reason: ['Reserved for automatic contest-cheating bans.'],
      });
    const user = await this.target(principal, username);
    const banned = await this.bans.ban(user, reason, (before) =>
      this.auditBan(principal, before, 'ban', { reason, isActive: false }),
    );
    if (!banned)
      throw new AppError('conflict', 409, 'That user is already banned');
  }

  /** Legacy `Profile.unban_user` (`AccountBans.unban`): a pending signup or a deactivated account stays inactive. Audit-logged. */
  async unban(principal: Principal, username: string): Promise<void> {
    const user = await this.target(principal, username);
    const isActive = activeAfterUnban(user);
    if (!(await this.bans.unban(user)))
      throw new AppError('conflict', 409, 'That user is not banned');
    await this.auditBan(principal, user, 'unban', { reason: null, isActive });
  }

  /** One `user` revision per ban or unban; the comment is the reason set or lifted. */
  private async auditBan(
    principal: Principal,
    user: UserDocument,
    action: 'ban' | 'unban',
    after: { reason: string | null; isActive: boolean },
  ): Promise<void> {
    await this.revisions.append({
      entity: 'user',
      entityId: user._id,
      action,
      userId: principal.userId,
      changes: {
        banReason: { before: user.banReason, after: after.reason },
        isActive: { before: user.isActive, after: after.isActive },
      },
      comment: after.reason ?? user.banReason ?? '',
    });
  }

  /** Recovery for a locked-out user: removes TOTP and every security key and the API token, then signs the user out everywhere. Audit-logged as a `user` revision. */
  async resetTwoFactor(principal: Principal, username: string): Promise<void> {
    const user = await this.target(principal, username);
    await this.users.revokeCredentials(user._id, {
      apiTokenHash: null,
      isTotpEnabled: false,
      totpKey: null,
      scratchCodes: null,
      isWebauthnEnabled: false,
      webauthnCredentials: [],
    });
    await this.revisions.append({
      entity: 'user',
      entityId: user._id,
      action: 'reset_two_factor',
      userId: principal.userId,
      changes: {
        isTotpEnabled: { before: user.isTotpEnabled, after: false },
        isWebauthnEnabled: { before: user.isWebauthnEnabled, after: false },
        webauthnCredentials: {
          before: user.webauthnCredentials?.length ?? 0,
          after: 0,
        },
      },
      comment: 'Two-factor reset by staff',
    });
    await this.sessions.destroyAllForUser(user._id);
  }

  /** Legacy `can_be_banned_by`, plus: only a user whose permissions the moderator holds too. */
  private async target(
    principal: Principal,
    username: string,
  ): Promise<UserDocument> {
    const user = await this.users.findByUsername(username);
    if (!user) throw new AppError('not_found', 404, 'No such user');
    if (user._id === principal.userId || user.isSuperuser)
      throw new AppError('forbidden', 403, 'You cannot moderate this user');
    assertHoldsRightsOf(this.principals, principal, user);
    return user;
  }
}
