import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { membersOf } from '@libs/community';
import { Organization, User, uuidStr } from '@libs/database';
import type { Migration } from '../migration';

/** Stores the member number of each organization again, now without the signups that nobody activated. The points job
 *  writes the number only after a membership change. */
@Injectable()
export class OrganizationMemberCountsMigration implements Migration {
  readonly id = '2026-12-22-organization-member-counts';

  constructor(
    @InjectModel(Organization.name)
    private readonly organizations: Model<Organization>,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  async run(): Promise<number> {
    let corrected = 0;
    const organizations = await this.organizations
      .find({}, { memberCount: 1 })
      .lean()
      .exec();
    for (const { _id, memberCount } of organizations) {
      const members = await this.users
        .countDocuments(membersOf(uuidStr(_id)))
        .exec();
      if (members === memberCount) continue;
      await this.organizations
        .updateOne(
          { _id },
          { $set: { memberCount: members } },
          { timestamps: false },
        )
        .exec();
      corrected += 1;
    }
    return corrected;
  }
}
