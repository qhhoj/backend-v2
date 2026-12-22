import { chargedOrganization } from '@libs/problems';
import type { ChargeSubject } from '@libs/problems';

export { chargedOrganization };
export type { ChargeSubject };

/**
 * The organization to charge when an edit moves an uncharged contest or problem
 * into one. A subject is never charged twice.
 */
export function newlyChargedOrganization(
  principal: { isSuperuser: boolean },
  stored: ChargeSubject,
  fields: ChargeSubject,
): string | null {
  if (chargedOrganization(principal, stored) !== null) return null;
  return chargedOrganization(principal, {
    isOrganizationPrivate:
      fields.isOrganizationPrivate ?? stored.isOrganizationPrivate,
    organizations: fields.organizations ?? stored.organizations,
  });
}
