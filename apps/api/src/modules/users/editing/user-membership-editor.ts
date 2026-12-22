import { Injectable } from '@nestjs/common';
import type { UserDocument } from '@libs/auth';
import { AppError, ValidationFailedError } from '@libs/common';
import { uuidStr } from '@libs/database';
import { OrganizationAdminsService } from '../../organizations/core/organization-admins.service';
import { OrganizationMembersRepository } from '../../organizations/core/organization-members.repository';
import { OrganizationPointsService } from '../../organizations/core/organization-points.service';
import { OrganizationsRepository } from '../../organizations/core/organizations.repository';

export interface MembershipPlan {
  current: string[];
  next: string[];
  added: string[];
  dropped: string[];
}

const membershipIssue = (code: string, message: string) =>
  new ValidationFailedError(message, [
    { field: 'organizations', code, message },
  ]);

/**
 * Replaces a user's whole membership list. `plan` checks, and `write` runs
 * after the other checks of the edit have passed. Staff edits bypass the
 * open-organization cap and `slots`.
 */
@Injectable()
export class UserMembershipEditor {
  constructor(
    private readonly organizations: OrganizationsRepository,
    private readonly admins: OrganizationAdminsService,
    private readonly members: OrganizationMembersRepository,
    private readonly points: OrganizationPointsService,
  ) {}

  /**
   * Null when unchanged. Every added organization must exist and no dropped one
   * may be administered by the user. Writes nothing.
   */
  async plan(
    user: UserDocument,
    next: string[] | undefined,
  ): Promise<MembershipPlan | null> {
    const current = user.organizations.map(uuidStr);
    if (next === undefined || next.join() === current.join()) return null;
    const added = next.filter((id) => !current.includes(id));
    const dropped = current.filter((id) => !next.includes(id));
    if ((await this.organizations.findByIds(added)).length !== added.length)
      throw membershipIssue(
        'organization_unknown',
        'Choose existing organizations.',
      );
    await this.assertNotAdmin(user._id, dropped);
    return { current, next, added, dropped };
  }

  private async assertNotAdmin(
    userId: string,
    organizationIds: string[],
  ): Promise<void> {
    if (await this.organizations.administersAny(userId, organizationIds))
      throw membershipIssue(
        'organization_admin_member',
        'Remove the user as an organization admin first.',
      );
  }

  /** Compare-and-set on the whole list. */
  async write(
    user: UserDocument,
    { current, next, added, dropped }: MembershipPlan,
  ): Promise<void> {
    await this.admins.exclusively(async () => {
      await this.assertNotAdmin(user._id, dropped);
      if (!(await this.members.reorderIfUnchanged(user._id, current, next)))
        throw new AppError(
          'conflict',
          409,
          'Memberships changed meanwhile; try again',
        );
    });
    await this.points.refresh([...added, ...dropped]);
  }

  /** An account that never logged in is a member only while it is active (`membersOf`). Never throws. */
  recountAfterActivation(user: UserDocument): Promise<void> {
    return this.points.refresh(user.organizations.map(uuidStr));
  }
}
