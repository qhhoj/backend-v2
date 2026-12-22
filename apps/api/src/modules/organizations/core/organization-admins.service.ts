import { Inject, Injectable } from '@nestjs/common';
import { REDIS, withRedisLock } from '@libs/common';
import { SettingsService } from '@libs/settings';
import type Redis from 'ioredis';
import { OrganizationMembersRepository } from './organization-members.repository';
import { OrganizationsRepository } from './organizations.repository';
import {
  ORGANIZATION_ADMIN_LOCK_SECONDS,
  ORGANIZATION_ADMIN_WAIT_SECONDS,
} from './rate-limits';

/** Who administers organizations, and the admin role that comes with it. */
@Injectable()
export class OrganizationAdminsService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly organizations: OrganizationsRepository,
    private readonly members: OrganizationMembersRepository,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Runs a change of administrators, or a removal of members, alone: read what it depends on inside
   * `work`. Take this lock before an organization's member lock, never after.
   */
  exclusively<Result>(work: () => Promise<Result>): Promise<Result> {
    return withRedisLock(
      this.redis,
      {
        key: 'organization-admins',
        ttlSeconds: ORGANIZATION_ADMIN_LOCK_SECONDS,
        busyMessage: 'Another admin change is in progress; try again',
        waitSeconds: ORGANIZATION_ADMIN_WAIT_SECONDS,
      },
      work,
    );
  }

  /** Skipped when the role does not exist. */
  async grantRole(userIds: readonly string[]): Promise<void> {
    const roleId = await this.roleId();
    if (roleId) await this.members.grantGroup(userIds, roleId);
  }

  /** Takes the role from those of `formerAdminIds` who administer no organization any more. */
  async dropIdleRole(formerAdminIds: readonly string[]): Promise<void> {
    if (!formerAdminIds.length) return;
    const roleId = await this.roleId();
    if (!roleId) return;
    const idle: string[] = [];
    for (const id of formerAdminIds)
      if ((await this.organizations.countAdminRoles(id)) === 0) idle.push(id);
    await this.members.revokeGroup(idle, roleId);
  }

  private roleId(): Promise<string | null> {
    return this.members.findAdminRoleId(
      this.settings.get('organization.adminRoleId'),
    );
  }
}
