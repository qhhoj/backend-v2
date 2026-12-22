import { isActiveSuperuser } from '../users/active-superuser';
import type { UserDocument, UsersRepository } from '../users/users.repository';
import type { SessionData } from './session.service';

/**
 * A session stands while the user is active with an unchanged credential epoch.
 * An impersonation also needs its impersonator to still be a superuser at the
 * same epoch.
 */
export async function sessionCurrent(
  users: Pick<UsersRepository, 'findById'>,
  session: SessionData,
  user: UserDocument,
): Promise<boolean> {
  if (!user.isActive || user.credentialEpoch !== session.credentialEpoch)
    return false;
  if (!session.impersonatorId) return true;
  const impersonator = await users.findById(session.impersonatorId);
  return (
    isActiveSuperuser(impersonator) &&
    impersonator.credentialEpoch === session.impersonatorEpoch
  );
}
