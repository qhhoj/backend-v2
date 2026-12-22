import { Injectable } from '@nestjs/common';
import { UsersRepository } from '@libs/auth';
import type { Principal } from '@libs/auth';
import { AppError, conflictIssue } from '@libs/common';
import {
  assertNotLockedByOfficialMode,
  MAX_OPEN_ORGANIZATIONS,
} from '@libs/community';
import { uuidStr } from '@libs/database';
import { SettingsService } from '@libs/settings';
import { MemberAdmission } from '../core/member-admission.service';
import { OrganizationAccess } from '../core/organization-access';
import { OrganizationAdminsService } from '../core/organization-admins.service';
import { OrganizationMembersRepository } from '../core/organization-members.repository';
import { OrganizationPointsService } from '../core/organization-points.service';
import {
  OrganizationsRepository,
  type OrganizationDocument,
} from '../core/organizations.repository';
import { OrganizationsService } from '../core/organizations.service';
import { OrganizationRevisionsService } from '../editing/organization-revisions.service';

const conflict = (message: string) => new AppError('conflict', 409, message);

@Injectable()
export class MembershipService {
  constructor(
    private readonly organizationsService: OrganizationsService,
    private readonly organizations: OrganizationsRepository,
    private readonly members: OrganizationMembersRepository,
    private readonly admins: OrganizationAdminsService,
    private readonly users: UsersRepository,
    private readonly points: OrganizationPointsService,
    private readonly admission: MemberAdmission,
    private readonly settings: SettingsService,
    private readonly history: OrganizationRevisionsService,
  ) {}

  /** Legacy `JoinOrganization`: open organizations only, at most three open ones per user (private ones do not count). The `slots` count and the write share the organization's member lock, so parallel joins cannot overfill it. */
  async join(principal: Principal, slug: string): Promise<void> {
    assertNotLockedByOfficialMode(this.settings, principal);
    const organization = await this.organizationsService.bySlug(slug);
    if (!organization.isOpen)
      throw conflict('This organization is private; send a join request');
    const current = (await this.users.findById(
      principal.userId,
    ))!.organizations.map(uuidStr);
    if (current.includes(organization._id))
      throw conflict('You are already in this organization');
    await this.assertOpenCap(current);
    await this.admission.admit(
      organization._id,
      () =>
        conflictIssue(
          'organization',
          'organization_full',
          'The organization is full',
        ),
      async () => {
        if (
          !(await this.members.joinIfUnchanged(
            principal.userId,
            current,
            organization._id,
          ))
        )
          throw conflict('Your memberships changed meanwhile; try again');
      },
    );
    await this.points.refresh([organization._id]);
  }

  private async assertOpenCap(current: readonly string[]): Promise<void> {
    const open = (await this.organizations.findByIds([...current])).filter(
      (other) => other.isOpen,
    ).length;
    if (open >= MAX_OPEN_ORGANIZATIONS)
      throw conflict(
        `You may not be part of more than ${MAX_OPEN_ORGANIZATIONS} open organizations`,
      );
  }

  /**
   * An administrator gives up those rights too (kept in the organization's history), except the last
   * one, who must hand over first (`last_admin`).
   */
  async leave(principal: Principal, slug: string): Promise<void> {
    assertNotLockedByOfficialMode(this.settings, principal);
    const organizationId = await this.admins.exclusively(async () => {
      const organization = await this.organizationsService.bySlug(slug);
      if (!(await this.members.isMember(principal.userId, organization._id)))
        throw conflict('You are not in this organization');
      if (
        OrganizationAccess.isAdmin(
          principal,
          OrganizationAccess.accessView(organization),
        )
      )
        await this.stepDown(principal, organization);
      if (!(await this.members.remove(principal.userId, organization._id)))
        throw conflict('You are not in this organization');
      return organization._id;
    });
    await this.points.refresh([organizationId]);
  }

  private async stepDown(
    principal: Principal,
    organization: OrganizationDocument,
  ): Promise<void> {
    if (
      !(await this.organizations.removeAdminUnlessLast(
        organization._id,
        principal.userId,
      ))
    )
      throw conflictIssue(
        'user',
        'last_admin',
        'You are the only administrator; make someone else an administrator before you leave',
      );
    await this.admins.dropIdleRole([principal.userId]);
    const { adminIds } = OrganizationAccess.accessView(organization);
    await this.history.recordChange(principal, organization._id, {
      action: 'edit',
      before: { adminIds },
      after: { adminIds: adminIds.filter((id) => id !== principal.userId) },
    });
  }

  /** Legacy `KickUserWidgetView`: administrators remove members, never admins. */
  async kick(
    principal: Principal,
    slug: string,
    userId: string,
  ): Promise<void> {
    const organizationId = await this.admins.exclusively(async () => {
      const organization = await this.organizationsService.administered(
        principal,
        slug,
      );
      if (OrganizationAccess.accessView(organization).adminIds.includes(userId))
        throw conflictIssue(
          'user',
          'admin_not_kickable',
          'Admins cannot be kicked',
        );
      if (!(await this.members.remove(userId, organization._id)))
        throw conflictIssue(
          'user',
          'not_member',
          'That user is not in this organization',
        );
      return organization._id;
    });
    await this.points.refresh([organizationId]);
    const kicked = await this.users.findById(userId);
    await this.history.recordKick(
      principal,
      organizationId,
      kicked?.username ?? userId,
    );
  }
}
