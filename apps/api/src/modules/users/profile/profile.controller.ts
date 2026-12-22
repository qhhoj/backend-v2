import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Get, Patch } from '@nestjs/common';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { RefuseNullFieldsPipe } from '@libs/common';
import { NULLABLE_PROFILE_FIELDS, UpdateProfileDto } from './dto/profile.dto';
import type { ProfileResponse } from './dto/profile.response';
import { ProfileService } from './profile.service';

@ApiTags('Account')
@Controller('api/internal/profile')
export class ProfileController {
  constructor(private readonly profile: ProfileService) {}

  /**
   * Get my profile
   *
   * @remarks
   * Signed-in callers only. Returns the editable profile of the caller: about
   * text (source and rendered HTML), display name, time zone, default
   * programming language, site theme, appearance, and the organizations the
   * caller belongs to in display order.
   */
  @Get()
  get(@CurrentAuth() auth: AuthContext): Promise<ProfileResponse> {
    return this.profile.get(auth.principal);
  }

  /**
   * Update my profile
   *
   * @remarks
   * Signed-in callers only. Send only the fields to change; only `appearance`
   * accepts null. `organizations` can only reorder or shorten your memberships.
   * Errors: 400 `unknown_language` or `organizations_not_editable`; 403
   * `forbidden` for `about` or `firstName` in an official contest, or `about`
   * while muted or before 5 solves; 409 `conflict` when you leave an
   * organization that you administer or memberships changed.
   */
  @Patch()
  update(
    @CurrentAuth() auth: AuthContext,
    @Body(new RefuseNullFieldsPipe(NULLABLE_PROFILE_FIELDS))
    body: UpdateProfileDto,
  ): Promise<ProfileResponse> {
    return this.profile.update(auth.principal, body);
  }
}
