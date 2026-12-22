import type { Principal } from '@libs/auth';
import type { CreationTarget } from '../../organizations/creation/organization-creation-rights.service';
import type { CreateProblemDto } from './dto/problem-edit.dto';

/** The staff people fields an organization create may fill without `judge.edit_all_problem`. */
const PEOPLE_FIELDS = ['authors', 'curators'] as const;
type PeopleField = (typeof PEOPLE_FIELDS)[number];

/**
 * An organization create may name its admins or the requester as `authors` or
 * `curators`. Anyone else needs `judge.edit_all_problem`, because these roles
 * give edit rights.
 */
export function organizationPeopleWaiver(
  principal: Principal,
  target: Pick<CreationTarget, 'adminIds'>,
  people: Partial<Record<PeopleField, string[]>>,
): ReadonlyArray<keyof CreateProblemDto> {
  const allowed = new Set([...target.adminIds, principal.userId]);
  return PEOPLE_FIELDS.filter((field) =>
    (people[field] ?? []).every((id) => allowed.has(id)),
  );
}
