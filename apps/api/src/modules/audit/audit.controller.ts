import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CurrentAuth, RequirePermission } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { AuditFeedService } from './audit-feed.service';
import { AuditFeedResponse } from './dto/audit-entry.response';
import { AuditQueryDto } from './dto/audit-query.dto';

@RequirePermission('judge.change_settings')
@ApiTags('Admin: site & settings')
@Controller('api/internal/admin/audit')
export class AuditController {
  constructor(private readonly feed: AuditFeedService) {}

  /**
   * List recorded changes across the site
   *
   * @remarks
   * Requires `judge.change_settings`. Returns the newest changes first, 50 per
   * page (`limit` 1-50), with the actor, the action, the object and the names
   * of the changed fields. Values are never returned. The label and the note
   * are empty when the object needs a permission that you do not hold. Settings
   * that only a superuser may change are listed for superusers only. For the
   * next page, send `nextBefore` as `before`.
   */
  @Get()
  list(
    @Query() query: AuditQueryDto,
    @CurrentAuth() auth: AuthContext,
  ): Promise<AuditFeedResponse> {
    return this.feed.list(query, auth.principal);
  }
}
