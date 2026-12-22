export interface ChargeSubject {
  isOrganizationPrivate?: boolean;
  organizations?: readonly string[];
}

/**
 * The first organization of an organization-private subject, else null. Judging
 * time is charged to it, whoever acts.
 */
export function ownerOrganization(subject: ChargeSubject): string | null {
  if (!subject.isOrganizationPrivate) return null;
  return subject.organizations?.[0] ?? null;
}

/**
 * The organization a creation or a write is charged to: the owner
 * (`ownerOrganization`), except that superusers are exempt (null). Shared by
 * the api and the worker's Polygon sync.
 */
export function chargedOrganization(
  principal: { isSuperuser: boolean },
  subject: ChargeSubject,
): string | null {
  return principal.isSuperuser ? null : ownerOrganization(subject);
}
