import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  passwordIssues,
  Passwords,
  PwnedPasswordService,
  sha256,
  unusablePassword,
  UsersRepository,
} from '@libs/auth';
import type { UserDocument } from '@libs/auth';
import {
  AppError,
  DAY_MS,
  isDuplicateKey,
  limiterAddress,
  MAILER,
  RateLimitService,
  REDIS,
  ValidationFailedError,
} from '@libs/common';
import type { FieldIssue, Mailer } from '@libs/common';
import { ActivationKey, Language, uuidStr } from '@libs/database';
import type { User } from '@libs/database';
import Redis from 'ioredis';
import { Model } from 'mongoose';
import { PasswordResetService } from '../password-reset/password-reset.service';
import type { ActivationResponse } from './dto/activation.response';
import { MemberAdmission } from '../../organizations/core/member-admission.service';
import { OrganizationPointsService } from '../../organizations/core/organization-points.service';
import { OrganizationsRepository } from '../../organizations/core/organizations.repository';
import { EMAIL_TAKEN } from '../../accounts/email';
import { withEmailLock } from '../../accounts/email-lock';
import { USERNAME_TAKEN } from '../../accounts/username';
import { ACTIVATION_DAYS, ActivationService } from './activation.service';
import type { RegisterDto } from './dto/register.dto';
import {
  REGISTRATION_IP_LIMIT,
  REGISTRATION_WINDOW_SECONDS,
  USERNAME_CHECK_IP_LIMIT,
  USERNAME_CHECK_WINDOW_SECONDS,
} from '../core/rate-limits';

const DEFAULT_LANGUAGE_KEY = 'CPP17';
const ORGANIZATION_FULL: FieldIssue = {
  field: 'organizationId',
  code: 'organization_full',
  message: 'This organization is full.',
};

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);

  constructor(
    private readonly users: UsersRepository,
    private readonly pwned: PwnedPasswordService,
    private readonly passwords: Passwords,
    private readonly rateLimit: RateLimitService,
    private readonly activation: ActivationService,
    private readonly organizationPoints: OrganizationPointsService,
    private readonly admission: MemberAdmission,
    @InjectModel(ActivationKey.name)
    private readonly activationKeys: Model<ActivationKey>,
    @InjectModel(Language.name) private readonly languages: Model<Language>,
    private readonly organizations: OrganizationsRepository,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly passwordReset: PasswordResetService,
  ) {}

  register(body: RegisterDto, ip: string): Promise<void> {
    return this.withRegistrationSlot(body.email, ip, () =>
      this.registerLocked(body, ip),
    );
  }

  /**
   * Runs a signup under the per-IP budget and the per-email lock; every signup
   * path (password, social) goes through here.
   */
  async withRegistrationSlot<Result>(
    email: string,
    ip: string,
    signup: () => Promise<Result>,
  ): Promise<Result> {
    // Never released: every attempt, successful or not, spends budget.
    await this.rateLimit.reserve(
      [`register:ip:${limiterAddress(ip)}`],
      REGISTRATION_IP_LIMIT,
      REGISTRATION_WINDOW_SECONDS,
    );
    return withEmailLock(
      this.redis,
      email,
      'Registration in progress; try again',
      signup,
    );
  }

  /**
   * Username/email uniqueness and password policy; throws `validation_failed`
   * with per-field messages. Call under `withRegistrationSlot`.
   */
  async assertRegistrable({
    username,
    email,
    password,
    languageId,
    organizationId,
  }: RegisterDto): Promise<void> {
    const issues: FieldIssue[] = [];
    if (await this.isTaken(() => this.users.findByUsername(username)))
      issues.push(USERNAME_TAKEN);
    if (await this.isTaken(() => this.users.findByEmail(email)))
      issues.push(EMAIL_TAKEN);
    if (languageId && !(await this.languages.exists({ _id: languageId })))
      issues.push({
        field: 'languageId',
        code: 'language_unknown',
        message: 'Choose one of the listed languages.',
      });
    const organizationIssue =
      organizationId && (await this.organizationIssue(organizationId));
    if (organizationIssue) issues.push(organizationIssue);
    issues.push(
      ...(await passwordIssues(
        this.pwned,
        password,
        { username, email },
        'password',
      )),
    );
    if (issues.length)
      throw new ValidationFailedError('Registration rejected', issues);
  }

  /**
   * Unknown, private, unlisted or deleted, or already at `slots`. The `slots`
   * check here only answers early; the insert re-checks it under the member
   * lock.
   */
  private async organizationIssue(
    organizationId: string,
  ): Promise<FieldIssue | null> {
    if (!(await this.organizations.isJoinableAtSignup(organizationId)))
      return {
        field: 'organizationId',
        code: 'organization_unavailable',
        message: 'Choose one of the listed open organizations.',
      };
    return (await this.admission.isFull(organizationId))
      ? ORGANIZATION_FULL
      : null;
  }

  private async registerLocked(body: RegisterDto, ip: string): Promise<void> {
    await this.assertRegistrable(body);
    const { username, email, password } = body;
    const user = await this.createUser(
      {
        username,
        email,
        password,
        isActive: false,
        passwordSetBeforeVerification: true,
        ...(await this.profileFields(body)),
      },
      ip,
    );
    let key: string;
    try {
      key = await this.activation.createKey(user._id, user.credentialEpoch);
    } catch (error) {
      await this.rollback(user._id, error);
      throw error;
    }
    try {
      await this.mailer.send(this.activation.mail(email, key));
    } catch (error) {
      await this.rollback(user._id, error);
      throw new AppError(
        'mail_unavailable',
        503,
        'Could not send the activation email; try again later',
      );
    }
  }

  /** With no language chosen, the default is C++17. */
  async profileFields({
    languageId,
    organizationId,
  }: Pick<RegisterDto, 'languageId' | 'organizationId'>): Promise<
    Pick<User, 'languageId' | 'organizations'>
  > {
    return {
      languageId: languageId ?? (await this.defaultLanguageId()),
      organizations: organizationId ? [organizationId] : [],
    };
  }

  /** Null when the catalog has no active C++17. */
  private async defaultLanguageId(): Promise<string | null> {
    const language = await this.languages
      .findOne({ key: DEFAULT_LANGUAGE_KEY, isActive: true }, { _id: 1 })
      .lean()
      .exec();
    return language ? uuidStr(language._id) : null;
  }

  /** Queues the recount of the organization that an active signup belongs to; never throws. */
  announceMembership(user: UserDocument): Promise<void> {
    return user.organizations.length
      ? this.organizationPoints.refresh(user.organizations.map(uuidStr))
      : Promise.resolve();
  }

  /** Whether `username` could be registered now; spends the caller's per-IP budget. */
  async usernameAvailable(username: string, ip: string): Promise<boolean> {
    await this.rateLimit.reserve(
      [`username-check:ip:${limiterAddress(ip)}`],
      USERNAME_CHECK_IP_LIMIT,
      USERNAME_CHECK_WINDOW_SECONDS,
    );
    return this.users.isUsernameFree(
      username,
      new Date(Date.now() - ACTIVATION_DAYS * DAY_MS),
    );
  }

  /**
   * Abandoned signups are deleted and the lookup repeats, because imported data
   * can hold several matches.
   */
  private async isTaken(
    find: () => Promise<UserDocument | null>,
  ): Promise<boolean> {
    const cutoff = new Date(Date.now() - ACTIVATION_DAYS * DAY_MS);
    for (let existing = await find(); existing; existing = await find()) {
      if (!(await this.users.deleteStalePendingUser(existing._id, cutoff)))
        return true;
      await this.activationKeys.deleteMany({ userId: existing._id }).exec();
    }
    return false;
  }

  private async rollback(userId: string, cause: unknown): Promise<void> {
    this.logger.error(
      `Registration rollback for ${userId}: ${(cause as Error).message}`,
    );
    try {
      await Promise.all([
        this.users.delete(userId),
        this.activationKeys.deleteMany({ userId }).exec(),
      ]);
    } catch (error) {
      this.logger.error(
        `Registration rollback failed for ${userId}: ${(error as Error).message}`,
      );
    }
  }

  /** Activation proves the mailbox, not a password chosen before it: that one is voided and the owner is mailed a reset
   *  link. A failed mail is only logged: the reset form sends another. */
  async activate(key: string): Promise<ActivationResponse> {
    const record = await this.activationKeys
      .findOneAndDelete({
        keyHash: sha256(key),
        expiresAt: { $gt: new Date() },
      })
      .exec();
    const user =
      record &&
      (await this.users.activate(
        uuidStr(record.userId),
        record.credentialEpoch,
        unusablePassword(),
      ));
    if (!user)
      throw new AppError(
        'invalid_token',
        400,
        'Activation link is invalid or expired',
      );
    const organizationFull = !(await this.takePlaces(user));
    await this.announceMembership(user);
    const passwordVoided = user.passwordSetBeforeVerification === true;
    const passwordResetSent = passwordVoided && (await this.mailReset(user));
    return { organizationFull, passwordResetSent, passwordVoided };
  }

  /** False when an organization of the signup filled up before its activation. A failed check keeps the membership. */
  private async takePlaces(user: UserDocument): Promise<boolean> {
    try {
      const taken = await Promise.all(
        user.organizations.map((id) =>
          this.admission.takePlace(user._id, uuidStr(id)),
        ),
      );
      return taken.every(Boolean);
    } catch (error) {
      this.logger.error(
        `Place at activation of ${user._id} not checked: ${(error as Error).message}`,
      );
      return true;
    }
  }

  private async mailReset(user: UserDocument): Promise<boolean> {
    try {
      await this.passwordReset.sendTo(user);
      return true;
    } catch (error) {
      this.logger.error(
        `Reset mail at activation of ${user._id} failed: ${(error as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Hashes the password (queued under the client `ip`) and inserts the user; a
   * username that lost a race maps to the same error as the up-front check.
   */
  async createUser(
    {
      password,
      ...fields
    }: Partial<User> &
      Pick<User, 'username' | 'email'> & {
        password: string;
      },
    ip: string,
  ): Promise<UserDocument> {
    const hashed = await this.passwords.hash(password, ip);
    try {
      return await this.insertWithinSlots({ ...fields, password: hashed });
    } catch (error) {
      if (isDuplicateKey(error, 'socialAuth.uid'))
        throw new AppError(
          'conflict',
          409,
          'This social account is already linked',
        );
      if (isDuplicateKey(error))
        throw new ValidationFailedError('Registration rejected', [
          USERNAME_TAKEN,
        ]);
      throw error;
    }
  }

  /** A signup into an organization is admitted against `slots` like a join (`MemberAdmission`). */
  private insertWithinSlots(fields: Partial<User>): Promise<UserDocument> {
    const [organizationId] = (fields.organizations ?? []).map(uuidStr);
    if (!organizationId) return this.users.create(fields);
    return this.admission.admit(
      organizationId,
      () =>
        new ValidationFailedError('Registration rejected', [ORGANIZATION_FULL]),
      () => this.users.create(fields),
    );
  }
}
