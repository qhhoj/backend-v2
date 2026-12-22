import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { CI, isUuid, User, uuidStr, WebauthnCredential } from '@libs/database';
import { AppError } from '@libs/common';
import { HydratedDocument, Model } from 'mongoose';

export type UserDocument = HydratedDocument<User>;

/** An abandoned signup: never activated, never logged in, not banned or deactivated by staff, older than `cutoff`. */
export const stalePendingFilter = (cutoff: Date) => ({
  isActive: false,
  banReason: null,
  deactivatedAt: null,
  lastLogin: null,
  dateJoined: { $lt: cutoff },
});

/** What a revoking write requires of the row besides its id; `credentialEpoch` 0 also matches rows from before the field. */
export interface CredentialMatch {
  password?: string;
  banReason?: null;
  credentialEpoch?: number;
}

const credentialFilter = ({ credentialEpoch, ...fields }: CredentialMatch) => ({
  ...fields,
  ...(credentialEpoch === undefined
    ? {}
    : {
        credentialEpoch:
          credentialEpoch === 0 ? { $in: [0, null] } : credentialEpoch,
      }),
});

/** In a pipeline update: the credential epoch raised by one. */
const nextEpoch = { $add: [{ $ifNull: ['$credentialEpoch', 0] }, 1] };

@Injectable()
export class UsersRepository {
  constructor(@InjectModel(User.name) private readonly users: Model<User>) {}

  async findById(id: string): Promise<UserDocument | null> {
    return isUuid(id) ? this.users.findById(id).exec() : null;
  }

  /** The signed-in user's row; a session outliving its user answers 401. */
  async signedIn(principal: { userId: string }): Promise<UserDocument> {
    const user = await this.findById(principal.userId);
    if (!user) throw new AppError('unauthorized', 401, 'Login required');
    return user;
  }

  findByIds(ids: string[]): Promise<UserDocument[]> {
    return ids.length
      ? this.users
          .find({ _id: { $in: ids } }, { username: 1, rating: 1 })
          .exec()
      : Promise.resolve([]);
  }

  /** `fields` is an optional Mongo projection, for callers that read few fields. */
  findByUsername(
    username: string,
    fields?: Record<string, 1>,
  ): Promise<UserDocument | null> {
    return this.users.findOne({ username }, fields).collation(CI).exec();
  }

  /** The account that used to be called `username` (staff rename), case-insensitive; the most recently renamed when several did. */
  findByPreviousUsername(username: string): Promise<UserDocument | null> {
    return this.users
      .findOne({ previousUsernames: username })
      .collation(CI)
      .sort({ renamedAt: -1 })
      .exec();
  }

  /** Renames and keeps the old name in `previousUsernames` (never the new one); false when the name changed meanwhile.
   *  A name another account holds throws the unique-index duplicate key. */
  async rename(id: string, from: string, to: string): Promise<boolean> {
    // One write: with two, a rename in between would lose a former name.
    const formerNames = {
      $filter: {
        input: {
          $setUnion: [
            { $ifNull: ['$previousUsernames', []] },
            { $literal: [from] },
          ],
        },
        cond: { $ne: [{ $toLower: '$$this' }, to.toLowerCase()] },
      },
    };
    const { matchedCount } = await this.users
      .updateOne({ _id: id, username: from }, [
        {
          $set: {
            username: { $literal: to },
            renamedAt: new Date(),
            previousUsernames: formerNames,
          },
        },
      ])
      .exec();
    return matchedCount === 1;
  }

  findByEmail(email: string): Promise<UserDocument | null> {
    return this.users.findOne({ email }).collation(CI).exec();
  }

  findBySocial(provider: string, uid: string): Promise<UserDocument | null> {
    // $elemMatch alone cannot use the partial index; the dotted $exists makes it eligible.
    return this.users
      .findOne({
        socialAuth: { $elemMatch: { provider, uid } },
        'socialAuth.uid': { $exists: true },
      })
      .exec();
  }

  /** False when the user has no link for this provider. */
  async unlinkSocial(userId: string, provider: string): Promise<boolean> {
    // Match on the link itself: timestamps make modifiedCount 1 even when nothing was pulled.
    const { matchedCount } = await this.users
      .updateOne(
        { _id: userId, 'socialAuth.provider': provider },
        { $pull: { socialAuth: { provider } } },
      )
      .exec();
    return matchedCount === 1;
  }

  async findActiveByEmail(email: string): Promise<UserDocument[]> {
    if (!email) return [];
    return this.users.find({ email, isActive: true }).collation(CI).exec();
  }

  create(fields: Partial<User>): Promise<UserDocument> {
    return this.users.create(fields);
  }

  async delete(id: string): Promise<void> {
    await this.users.deleteOne({ _id: id }).exec();
  }

  /** Conditional delete of an abandoned signup (see `stalePendingFilter`); the organizations it belonged to, or null when it does not qualify. */
  async deleteStalePendingUser(
    id: string,
    cutoff: Date,
  ): Promise<string[] | null> {
    const deleted = await this.users
      .findOneAndDelete(
        { _id: id, ...stalePendingFilter(cutoff) },
        { projection: { organizations: 1 } },
      )
      .lean()
      .exec();
    return deleted ? (deleted.organizations ?? []).map(uuidStr) : null;
  }

  /** Free, or taken only by abandoned signups that registration would reclaim; looks at every case-insensitive match. */
  async isUsernameFree(username: string, cutoff: Date): Promise<boolean> {
    return !(await this.users
      .exists({ username, $nor: [stalePendingFilter(cutoff)] })
      .collation(CI)
      .exec());
  }

  /** Signups waiting for activation (resend): inactive, not banned or deactivated by staff, never logged in, not yet abandoned (`dateJoined` after `cutoff`). */
  findPendingByEmail(email: string, cutoff: Date): Promise<UserDocument[]> {
    return this.users
      .find({
        email,
        isActive: false,
        banReason: null,
        deactivatedAt: null,
        lastLogin: null,
        dateJoined: { $gte: cutoff },
      })
      .collation(CI)
      .exec();
  }

  /**
   * Turns the account on; null when the user is missing, already active, banned, deactivated by staff, or past
   * `credentialEpoch` (the key was mailed before a credential revocation such as an e-mail change). In the same write, an
   * account whose password was chosen before the mailbox was proven (`passwordSetBeforeVerification`) gets `unusable`
   * as its password, loses its API token and moves its credential epoch. Returns the updated row.
   */
  activate(
    userId: string,
    credentialEpoch: number,
    unusable: string,
  ): Promise<UserDocument | null> {
    const flagged = { $eq: ['$passwordSetBeforeVerification', true] };
    const ifFlagged = (value: unknown, otherwise: unknown) => ({
      $cond: [flagged, value, otherwise],
    });
    return this.users
      .findOneAndUpdate(
        {
          _id: userId,
          isActive: false,
          banReason: null,
          deactivatedAt: null,
          ...credentialFilter({ credentialEpoch }),
        },
        [
          {
            $set: {
              isActive: true,
              password: ifFlagged({ $literal: unusable }, '$password'),
              apiTokenHash: ifFlagged(null, '$apiTokenHash'),
              credentialEpoch: ifFlagged(nextEpoch, '$credentialEpoch'),
            },
          },
        ],
        { new: true },
      )
      .exec();
  }

  /** Compare-and-set on the ban reason: a ban set meanwhile is never overwritten or cleared; false when the reason was no longer `expectedReason`. */
  async updateIfBanReason(
    id: string,
    expectedReason: string | null,
    changes: Partial<User>,
  ): Promise<boolean> {
    const { matchedCount } = await this.users
      .updateOne({ _id: id, banReason: expectedReason }, { $set: changes })
      .exec();
    return matchedCount === 1;
  }

  /** Bans an unbanned account and signs it out like `revokeCredentials`; the active flag is copied in the same write, for
   *  the unban. The row as it was before the ban, or null when the account was already banned. */
  ban(id: string, reason: string): Promise<UserDocument | null> {
    return this.users
      .findOneAndUpdate({ _id: id, banReason: null }, [
        {
          $set: {
            banReason: { $literal: reason },
            displayRank: 'banned',
            isUnlisted: true,
            isActive: false,
            isActiveBeforeBan: '$isActive',
            apiTokenHash: null,
            credentialEpoch: nextEpoch,
          },
        },
      ])
      .exec();
  }

  /** Writes `changes` and raises the credential epoch in the same write, so every session and reset link issued before it is refused even if the clean-up after it never runs. The updated row, or null when it no longer matches `match`. */
  revokeCredentials(
    id: string,
    changes: Partial<User>,
    match: CredentialMatch = {},
  ): Promise<UserDocument | null> {
    return this.users
      .findOneAndUpdate(
        { _id: id, ...credentialFilter(match) },
        { $set: changes, $inc: { credentialEpoch: 1 } },
        { new: true },
      )
      .exec();
  }

  /** Compare-and-set: the new token is written only while the account is active and still has the password and credential epoch the request was checked against. */
  async setApiTokenIfCurrent(
    id: string,
    expected: { password: string; credentialEpoch: number },
    apiTokenHash: string,
  ): Promise<boolean> {
    const { matchedCount } = await this.users
      .updateOne(
        { _id: id, isActive: true, ...credentialFilter(expected) },
        { $set: { apiTokenHash } },
      )
      .exec();
    return matchedCount === 1;
  }

  async update(id: string, changes: Partial<User>): Promise<void> {
    await this.users.updateOne({ _id: id }, { $set: changes }).exec();
  }

  /** Compare-and-set: false when the stored hash is no longer `expectedHash`. */
  async updatePasswordIfUnchanged(
    id: string,
    expectedHash: string,
    newHash: string,
  ): Promise<boolean> {
    const { matchedCount } = await this.users
      .updateOne(
        { _id: id, password: expectedHash },
        { $set: { password: newHash } },
      )
      .exec();
    return matchedCount === 1;
  }

  /** CAS: false when `lastTotpTimecode` is no longer `previous` (code already consumed). */
  async advanceTotpTimecode(
    userId: string,
    previous: number,
    next: number,
  ): Promise<boolean> {
    const { matchedCount } = await this.users
      .updateOne(
        {
          _id: userId,
          isTotpEnabled: true,
          lastTotpTimecode: previous,
        },
        { $set: { lastTotpTimecode: next } },
      )
      .exec();
    return matchedCount === 1;
  }

  /** CAS on the stored ciphertext: false when another request changed the scratch codes first. */
  async replaceScratchCodes(
    userId: string,
    expectedCiphertext: string | null,
    nextCiphertext: string | null,
  ): Promise<boolean> {
    const { matchedCount } = await this.users
      .updateOne(
        { _id: userId, scratchCodes: expectedCiphertext },
        { $set: { scratchCodes: nextCiphertext } },
      )
      .exec();
    return matchedCount === 1;
  }

  /** CAS: false when TOTP is already enabled with a key (a racing confirm won); a flag left without a key is enrolled over. Never sets the flag without a key. */
  async enableTotp(
    userId: string,
    fields: Pick<User, 'scratchCodes' | 'lastTotpTimecode'> & {
      totpKey: string;
    },
  ): Promise<boolean> {
    if (!fields.totpKey) throw new Error('enableTotp needs a TOTP key');
    const { matchedCount } = await this.users
      .updateOne(
        {
          _id: userId,
          $or: [{ isTotpEnabled: { $ne: true } }, { totpKey: null }],
        },
        { $set: { ...fields, isTotpEnabled: true } },
      )
      .exec();
    return matchedCount === 1;
  }

  /** CAS: false when a handle was already stored (a racing request won). */
  async setWebauthnUserHandle(
    userId: string,
    handle: Buffer,
  ): Promise<boolean> {
    const { matchedCount } = await this.users
      .updateOne(
        { _id: userId, webauthnUserHandle: null },
        { $set: { webauthnUserHandle: handle } },
      )
      .exec();
    return matchedCount === 1;
  }

  async addWebauthnCredential(
    userId: string,
    credential: WebauthnCredential,
  ): Promise<void> {
    await this.users
      .updateOne(
        { _id: userId },
        {
          $push: { webauthnCredentials: credential },
          $set: { isWebauthnEnabled: true },
        },
      )
      .exec();
  }

  /** CAS: only moves the sign counter forward; false when the stored counter is not lower (replay or clone). */
  async updateWebauthnCounter(
    userId: string,
    credId: string,
    counter: number,
  ): Promise<boolean> {
    const { matchedCount } = await this.users
      .updateOne(
        {
          _id: userId,
          webauthnCredentials: {
            $elemMatch: { credId, counter: { $lt: counter } },
          },
        },
        { $set: { 'webauthnCredentials.$.counter': counter } },
      )
      .exec();
    return matchedCount === 1;
  }

  /** False when the user has no credential with this id. */
  async removeWebauthnCredential(
    userId: string,
    credentialId: string,
  ): Promise<boolean> {
    if (!isUuid(credentialId)) return false;
    // Match on the credential itself: timestamps make modifiedCount 1 even when nothing was pulled.
    const { matchedCount } = await this.users
      .updateOne(
        { _id: userId, 'webauthnCredentials._id': credentialId },
        { $pull: { webauthnCredentials: { _id: credentialId } } },
      )
      .exec();
    if (matchedCount !== 1) return false;
    await this.users
      .updateOne(
        { _id: userId, webauthnCredentials: { $size: 0 } },
        { $set: { isWebauthnEnabled: false } },
      )
      .exec();
    return true;
  }
}
