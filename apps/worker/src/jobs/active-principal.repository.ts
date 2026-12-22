import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { buildPrincipal } from '@libs/auth';
import type { Principal } from '@libs/auth';
import { Group, User } from '@libs/database';
import type { Model } from 'mongoose';

/** The rights a job acts with are those its user has when it runs, not when it was queued. */
@Injectable()
export class ActivePrincipalRepository {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    @InjectModel(Group.name) private readonly groups: Model<Group>,
  ) {}

  /** Null when the account is gone or inactive. */
  async find(userId: string): Promise<Principal | null> {
    const user = await this.users.findById(userId).exec();
    if (!user?.isActive) return null;
    const groups = await this.groups.find({ _id: { $in: user.groups } }).exec();
    return buildPrincipal(user, groups);
  }
}
