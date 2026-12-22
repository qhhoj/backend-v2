import { ApiTags } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  CurrentAuth,
  NoImpersonation,
  RequirePermission,
  SessionOnly,
} from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { RefuseNullFieldsPipe } from '@libs/common';
import { UsernameParamDto } from '../../accounts/username-params.dto';
import {
  RenameUserDto,
  SetUserPasswordDto,
  UpdateUserByStaffDto,
} from './dto/user-edit.dto';
import {
  RenamedUserResponse,
  UserEditResponse,
} from './dto/user-edit.response';
import { UserCredentialsService } from './user-credentials.service';
import { UserProfileEditingService } from './user-profile-editing.service';
import { UserRenameService } from './user-rename.service';

/**
 * Staff edit other users from a browser session (API tokens get 403). Not while
 * impersonating: the impersonated user's rights and password would apply.
 */
@SessionOnly()
@NoImpersonation()
@ApiTags('Admin: users')
@Controller('api/internal/admin/users/:username')
export class UserEditingController {
  constructor(
    private readonly profiles: UserProfileEditingService,
    private readonly credentials: UserCredentialsService,
    private readonly renames: UserRenameService,
  ) {}

  /**
   * Get a user's editable profile
   *
   * @remarks
   * Requires `judge.change_profile` and a browser session. Returns the display
   * name, full name, about text, e-mail and organizations. Errors: 403
   * `forbidden` for a superuser unless you are one, 404 `not_found`.
   */
  @Get('profile')
  @RequirePermission('judge.change_profile')
  get(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
  ): Promise<UserEditResponse> {
    return this.profiles.get(auth.principal, username);
  }

  /**
   * Edit a user's profile
   *
   * @remarks
   * Requires `judge.change_profile` and a browser session, not on yourself;
   * `email` and `isActive` also need `auth.change_user`, and `email` your
   * `currentPassword`. An email change signs the user out, revokes their token
   * and removes social links. The change is logged as `staff_edit`. Errors: 400
   * `validation_failed` (`email_invalid`, `password_required`, `email_taken`,
   * `organization_unknown`, `organization_admin_member`), 400
   * `invalid_credentials`, 403 `forbidden` (`email_not_editable`,
   * `activation_not_editable`), 404 `not_found`, 409 `conflict`
   * (`user_banned`).
   */
  @Patch('profile')
  @RequirePermission('judge.change_profile')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
    @Body(new RefuseNullFieldsPipe()) dto: UpdateUserByStaffDto,
  ): Promise<UserEditResponse> {
    return this.profiles.update(auth, username, dto);
  }

  /**
   * Set a user's password
   *
   * @remarks
   * Requires `auth.change_user`, a browser session and your `currentPassword`
   * (400 `invalid_credentials`, then 429 `rate_limited`). Limited to 10
   * password or email changes per hour. Signs the user out, revokes their API
   * token and logs `staff_set_password`. Errors: 400 `validation_failed` on
   * `newPassword`, 403 `forbidden` for yourself or a stronger user, 404
   * `not_found`, 409 `conflict`. Returns 204.
   */
  @Post('password')
  @HttpCode(204)
  @RequirePermission('auth.change_user')
  setPassword(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
    @Body() dto: SetUserPasswordDto,
  ): Promise<void> {
    return this.credentials.setPassword(auth, username, dto);
  }

  /**
   * Send a password reset link
   *
   * @remarks
   * Requires `auth.change_user` and a browser session. Mails the reset link,
   * limited to 3 per hour per address (429 `rate_limited`), and logs
   * `staff_send_reset_link`. Errors: 403 `forbidden` for yourself or a stronger
   * user, 404 `not_found`, 409 `conflict` (`account_inactive` or
   * `email_missing`), 503 `mail_unavailable`. Returns 204.
   */
  @Post('password-reset')
  @HttpCode(204)
  @RequirePermission('auth.change_user')
  sendResetLink(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
  ): Promise<void> {
    return this.credentials.sendResetLink(auth, username);
  }

  /**
   * Remove a user's social sign-in links
   *
   * @remarks
   * Requires `auth.change_user` and a browser session. No Google, GitHub or
   * Facebook identity signs in to the account any more, and none can be linked
   * to it again. Their open sessions end. Recorded as a `user` revision
   * `staff_remove_social_links`.
   * Errors: 403 `forbidden` for yourself, a superuser unless you are one, or a
   * user holding a permission you lack, 404 `not_found`. Returns 204.
   */
  @Delete('social-links')
  @HttpCode(204)
  @RequirePermission('auth.change_user')
  removeSocialLinks(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
  ): Promise<void> {
    return this.credentials.removeSocialLinks(auth, username);
  }

  /**
   * Rename a user
   *
   * @remarks
   * Requires `auth.change_user` and a browser session, not on yourself. The old
   * name keeps opening the profile while no account holds it. The change is
   * logged as `staff_rename`. Errors: 400 `validation_failed`
   * (`username_invalid_characters`, `username_taken`), 403 `forbidden` for
   * yourself or a stronger user, 404 `not_found`, 409 `conflict` when renamed
   * meanwhile.
   */
  @Post('rename')
  @HttpCode(200)
  @RequirePermission('auth.change_user')
  rename(
    @CurrentAuth() auth: AuthContext,
    @Param() { username }: UsernameParamDto,
    @Body() dto: RenameUserDto,
  ): Promise<RenamedUserResponse> {
    return this.renames.rename(auth.principal, username, dto.username);
  }
}
