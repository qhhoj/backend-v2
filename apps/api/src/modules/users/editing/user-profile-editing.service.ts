import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  hasPermission,
  PrincipalService,
  SessionService,
  unusablePassword,
  UsersRepository,
} from '@libs/auth';
import type { AuthContext, Principal, UserDocument } from '@libs/auth';
import {
  AppError,
  conflictIssue,
  REDIS,
  ValidationFailedError,
} from '@libs/common';
import { uuidStr } from '@libs/database';
import type { User } from '@libs/database';
import type Redis from 'ioredis';
import { PasswordResetService } from '../../auth/password-reset/password-reset.service';
import { linkedProviders } from '../../auth/social/oauth-provider';
import { OrganizationsRepository } from '../../organizations/core/organizations.repository';
import { RevisionsRepository } from '../../shared/revisions.repository';
import { EMAIL_TAKEN, normaliseEmail } from '../../accounts/email';
import { withEmailLock } from '../../accounts/email-lock';
import type { UpdateUserByStaffDto } from './dto/user-edit.dto';
import { UserEditResponse } from './dto/user-edit.response';
import { asCurrentSuperuser } from '../access/superuser-lock';
import { changeableTarget, editableTarget } from './editable-target';
import { UserCredentialsService } from './user-credentials.service';
import { fieldChanges } from './user-field-changes';
import type { Changes } from './user-field-changes';
import { UserMembershipEditor } from './user-membership-editor';
import type { MembershipPlan } from './user-membership-editor';
import { FeedKeysRepository } from '../../contests/feed/feed-keys.repository';

/** A 403 for a field only `auth.change_user` holders may change, with its issue code. */
const needsChangeUser = (field: string, code: string) =>
  new AppError(
    'forbidden',
    403,
    `Changing ${field} needs auth.change_user`,
    undefined,
    undefined,
    {
      issues: [{ field, code, message: `You may not change ${field}.` }],
    },
  );

const userChanged = () =>
  new AppError('conflict', 409, 'The user changed; reload and retry');

/** The checked writes of one staff edit; undefined or null leaves that part as it is. */
interface StaffEdit {
  email: string | undefined;
  isActive: boolean | undefined;
  membership: MembershipPlan | null;
  fields: Partial<User>;
  fieldChangeLog: Changes;
}

/** The audit entry of an e-mail change, with the social links it removed. */
const emailChanges = (user: UserDocument, email: string): Changes => ({
  email: { before: user.email, after: email },
  ...(user.socialAuth.length
    ? { socialAuth: { before: linkedProviders(user.socialAuth), after: [] } }
    : {}),
});

/**
 * Staff edits of another user's profile. Every write leaves a `user` revision.
 */
@Injectable()
export class UserProfileEditingService {
  private readonly logger = new Logger(UserProfileEditingService.name);

  constructor(
    private readonly users: UsersRepository,
    private readonly sessions: SessionService,
    private readonly organizations: OrganizationsRepository,
    private readonly membership: UserMembershipEditor,
    private readonly revisions: RevisionsRepository,
    private readonly credentials: UserCredentialsService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly feedKeys: FeedKeysRepository,
    private readonly principals: PrincipalService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  async get(principal: Principal, username: string): Promise<UserEditResponse> {
    return this.respond(await editableTarget(this.users, principal, username));
  }

  /**
   * Not on yourself (your own settings have their own checks). Every check runs
   * before the first write; a write that loses a race (409) keeps the earlier
   * ones, and whatever was written is audited.
   */
  async update(
    auth: AuthContext,
    username: string,
    dto: UpdateUserByStaffDto,
  ): Promise<UserEditResponse> {
    const { principal } = auth;
    const user = await changeableTarget(
      this.users,
      this.principals,
      principal,
      username,
    );
    const email = this.emailChange(principal, user, dto.email);
    const isActive = this.activationChange(principal, user, dto.isActive);
    this.assertBanKept(user, dto);
    if (email !== undefined) {
      await this.assertEmailFree(user, email);
      await this.confirmForEmail(auth, dto.currentPassword);
    }
    const membership = await this.membership.plan(user, dto.organizations);
    const { fields, changes: fieldChangeLog } = fieldChanges(user, dto);
    const edit = { email, isActive, membership, fields, fieldChangeLog };
    await this.locked(principal, user, edit, async () => {
      const changes: Changes = {};
      try {
        await this.write(user, edit, changes);
      } finally {
        await this.audit(principal, user, changes);
        await this.followUp(user, changes);
      }
    });
    return this.respond((await this.users.findById(user._id))!);
  }

  /**
   * Holds the e-mail lock for a new address (as registration does) and the
   * superuser lock to deactivate a superuser.
   */
  private locked(
    principal: Principal,
    user: UserDocument,
    { email, isActive }: StaffEdit,
    work: () => Promise<void>,
  ): Promise<void> {
    const guarded = () =>
      user.isSuperuser && isActive === false
        ? asCurrentSuperuser(this.redis, this.users, principal, work)
        : work();
    return email === undefined
      ? guarded()
      : withEmailLock(
          this.redis,
          email,
          'This e-mail is being registered; try again',
          guarded,
        );
  }

  /** Notes each part in `changes` once it is stored, so a later part that fails leaves an exact audit row. */
  private async write(
    user: UserDocument,
    { email, isActive, membership, fields, fieldChangeLog }: StaffEdit,
    changes: Changes,
  ): Promise<void> {
    if (email !== undefined) await this.assertEmailFree(user, email);
    if (Object.keys(fields).length) {
      if (
        !(await this.users.updateIfBanReason(user._id, user.banReason, fields))
      )
        throw userChanged();
      Object.assign(changes, fieldChangeLog);
    }
    if (isActive !== undefined) {
      if (!(await this.writeActivation(user, isActive))) throw userChanged();
      changes.isActive = { before: user.isActive, after: isActive };
    }
    if (membership) {
      await this.membership.write(user, membership);
      changes.organizations = {
        before: membership.current,
        after: membership.next,
      };
    }
    if (email !== undefined) {
      await this.writeEmail(user, email);
      Object.assign(changes, emailChanges(user, email));
    }
  }

  /** What the stored changes lead to: ended sessions, revoked feed keys, recounted members, a reset link for an activated
   *  signup. */
  private async followUp(user: UserDocument, changes: Changes): Promise<void> {
    const deactivated = changes.isActive?.after === false;
    if (changes.email || deactivated)
      await this.sessions.destroyAllForUser(user._id);
    if (deactivated) await this.feedKeys.revokeMintedBy(user._id, new Date());
    if (changes.isActive) await this.membership.recountAfterActivation(user);
    if (changes.isActive?.after && !user.deactivatedAt)
      await this.mailResetLink(user._id);
  }

  /**
   * A new e-mail plus the public reset form is an account takeover, so it needs
   * the admin's password and credential budget like a password set.
   */
  private async confirmForEmail(
    auth: AuthContext,
    currentPassword: string | undefined,
  ): Promise<void> {
    if (!currentPassword)
      throw new ValidationFailedError('Password required', [
        {
          field: 'currentPassword',
          code: 'password_required',
          message: 'Enter your own password to change the e-mail.',
        },
      ]);
    await this.credentials.confirmAdmin(auth, currentPassword);
  }

  /** The ban route owns rank `banned` and the unlisting: a banned account keeps both until unbanned. */
  private assertBanKept(user: UserDocument, dto: UpdateUserByStaffDto): void {
    if (user.banReason === null) return;
    const field = (['displayRank', 'isUnlisted'] as const).find(
      (key) => dto[key] !== undefined && dto[key] !== user[key],
    );
    if (field)
      throw conflictIssue(field, 'user_banned', 'Unban the user instead');
  }

  private async audit(
    principal: Principal,
    user: UserDocument,
    changes: Changes,
  ): Promise<void> {
    if (Object.keys(changes).length)
      await this.revisions.append({
        entity: 'user',
        entityId: user._id,
        action: 'staff_edit',
        userId: principal.userId,
        changes,
        comment: 'Profile edited by staff',
      });
  }

  /** The normalised address when it differs from the stored one; needs `auth.change_user`. */
  private emailChange(
    principal: Principal,
    user: UserDocument,
    email: string | undefined,
  ): string | undefined {
    if (email === undefined) return undefined;
    const next = normaliseEmail(email);
    if (next === user.email) return undefined;
    if (!hasPermission(principal, 'auth.change_user'))
      throw needsChangeUser('email', 'email_not_editable');
    return next;
  }

  /** The new flag when it differs; needs `auth.change_user`, never a banned account (unban instead). */
  private activationChange(
    principal: Principal,
    user: UserDocument,
    isActive: boolean | undefined,
  ): boolean | undefined {
    if (isActive === undefined || isActive === user.isActive) return undefined;
    if (!hasPermission(principal, 'auth.change_user'))
      throw needsChangeUser('isActive', 'activation_not_editable');
    if (user.banReason !== null)
      throw conflictIssue('isActive', 'user_banned', 'Unban the user instead');
    return isActive;
  }

  /**
   * False when the user changed meanwhile. A ban is lifted only by the unban
   * action, so a banned account never matches.
   */
  private async writeActivation(
    user: UserDocument,
    isActive: boolean,
  ): Promise<boolean> {
    if (!isActive)
      // `deactivatedAt` keeps the row from being reclaimed as an abandoned signup.
      return !!(await this.users.revokeCredentials(
        user._id,
        { isActive, deactivatedAt: new Date(), apiTokenHash: null },
        { banReason: null },
      ));
    if (user.deactivatedAt)
      return this.users.updateIfBanReason(user._id, null, {
        isActive,
        deactivatedAt: null,
      });
    // A signup that was never activated: the same write as its activation key.
    return !!(await this.users.activate(
      user._id,
      user.credentialEpoch,
      unusablePassword(),
    ));
  }

  /** Activation replaces a password chosen before the mailbox was proven, so the owner needs a link to set one.
   *  A failed mail is only logged: the public reset form sends another. */
  private async mailResetLink(userId: string): Promise<void> {
    const user = await this.users.findById(userId);
    if (!user?.passwordSetBeforeVerification) return;
    try {
      await this.passwordReset.sendTo(user);
    } catch (error) {
      this.logger.error(
        `Reset mail at staff activation of ${userId} failed: ${(error as Error).message}`,
      );
    }
  }

  /**
   * E-mails are not uniquely indexed, so the check runs before the password
   * confirmation and again under the lock.
   */
  private async assertEmailFree(
    user: UserDocument,
    email: string,
  ): Promise<void> {
    const owner = await this.users.findByEmail(email);
    if (owner && owner._id !== user._id)
      throw new ValidationFailedError('E-mail rejected', [EMAIL_TAKEN]);
  }

  /**
   * The old mailbox may be in other hands, so everything issued through it is
   * revoked. The new address counts as verified.
   */
  private async writeEmail(user: UserDocument, email: string): Promise<void> {
    await this.users.revokeCredentials(user._id, {
      email,
      socialAuth: [],
      apiTokenHash: null,
    });
  }

  private async respond(user: UserDocument): Promise<UserEditResponse> {
    const organizations = await this.organizations.findByIds(
      user.organizations.map(uuidStr),
    );
    return UserEditResponse.from(user, organizations);
  }
}
