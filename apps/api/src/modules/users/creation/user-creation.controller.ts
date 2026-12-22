import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Post } from '@nestjs/common';
import {
  CurrentAuth,
  NoImpersonation,
  RequirePermission,
  SessionOnly,
} from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { CreateUsersDto } from './dto/user-creation.dto';
import { CreatedUserResponse } from './dto/user-creation.response';
import { UserCreationService } from './user-creation.service';

@NoImpersonation()
@ApiTags('Admin: users')
@Controller('api/internal/admin/users')
export class UserCreationController {
  constructor(private readonly creation: UserCreationService) {}

  /**
   * Create user accounts
   *
   * @remarks
   * Requires `auth.add_user` and a browser session. Creates up to 100 active
   * accounts, optionally in one organization (400 `validation_failed`,
   * `organization_unknown`). Each row is created or refused alone:
   * `username_invalid_characters`, `username_taken`, `email_invalid`,
   * `email_taken`, `invite_needs_email_only` or a password policy code. Each
   * account is logged as `staff_create`. A missing password is generated and
   * returned once, and `invite` mails a link instead (503 `mail_unavailable`).
   */
  @SessionOnly()
  @Post()
  @RequirePermission('auth.add_user')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateUsersDto,
  ): Promise<CreatedUserResponse[]> {
    return this.creation.create(auth.principal, dto);
  }
}
