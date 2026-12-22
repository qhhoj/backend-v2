import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import {
  CurrentAuth,
  NoImpersonation,
  RequirePermission,
  SessionOnly,
} from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { UsernameParamDto } from '../../accounts/username-params.dto';
import { BanDto } from './dto/ban.dto';
import { UserModerationService } from './user-moderation.service';

@SessionOnly()
@NoImpersonation()
@ApiTags('Admin: users')
@Controller('api/internal/users')
export class UserModerationController {
  constructor(private readonly moderation: UserModerationService) {}

  /**
   * Ban a user
   *
   * @remarks
   * Requires `judge.ban_user` and a browser session, not while impersonating
   * (API tokens get 403). Deactivates and hides the account, records the
   * reason, signs the user out and revokes their token. Errors: 400
   * `validation_failed` for the reserved cheating reason, 403 `forbidden` for
   * yourself, a superuser or a stronger user, 404 `not_found`, 409 `conflict`
   * if already banned. Returns 204.
   */
  @Post(':username/ban')
  @HttpCode(204)
  @RequirePermission('judge.ban_user')
  ban(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
    @Body() { reason }: BanDto,
  ): Promise<void> {
    return this.moderation.ban(auth.principal, username, reason);
  }

  /**
   * Unban a user
   *
   * @remarks
   * Requires `judge.ban_user` and a browser session (API tokens get 403), not
   * while impersonating. Restores the account as an active, listed `user`,
   * whatever rank it had before. Errors: 403 `forbidden` when targeting
   * yourself, a superuser or a user holding a permission you lack, 404
   * `not_found`, 409 `conflict` when the user is not banned. Returns 204.
   */
  @Post(':username/unban')
  @HttpCode(204)
  @RequirePermission('judge.ban_user')
  unban(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
  ): Promise<void> {
    return this.moderation.unban(auth.principal, username);
  }

  /**
   * Reset a user's two-factor sign-in
   *
   * @remarks
   * Requires `judge.ban_user` and a browser session (API tokens get 403), not
   * while impersonating, like the other staff credential routes. Removes the
   * user's authenticator app and all security keys so a locked-out user can
   * sign in again, signs them out everywhere, revokes their API token and
   * records a `user` revision for audit. Errors: 403 `forbidden` when targeting
   * yourself, a superuser or a user holding a permission you lack, 404
   * `not_found`. Returns 204.
   */
  @Post(':username/reset-two-factor')
  @HttpCode(204)
  @RequirePermission('judge.ban_user')
  resetTwoFactor(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
  ): Promise<void> {
    return this.moderation.resetTwoFactor(auth.principal, username);
  }
}
