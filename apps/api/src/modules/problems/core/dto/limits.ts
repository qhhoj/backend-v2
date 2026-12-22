import { hasPermission } from '@libs/auth';
import type { Principal } from '@libs/auth';

export { MAX_MARKDOWN_LENGTH } from '@libs/problems';
/**
 * `judge.create_mass_testcases` raises the case limit to `MAX_TESTCASES_MASS`.
 */
export const MAX_TESTCASES = 300;
export const MAX_TESTCASES_MASS = 9999;
/** The editor UI warns above this many cases. The server never enforces it. */
export const SOFT_TESTCASES = 50;
/** Fastify's default 1 MiB is too small for 9999 cases (1.6-3.8 MB of JSON); only the data PUT route is raised. */
export const DATA_BODY_LIMIT_BYTES = 8 * 1024 * 1024;
/** Total size of all per-case generator and checker arguments in one request. */
export const MAX_CASE_ARGS_BYTES = 1024 * 1024;
export const maxTestcasesFor = (principal: Principal): number =>
  hasPermission(principal, 'judge.create_mass_testcases')
    ? MAX_TESTCASES_MASS
    : MAX_TESTCASES;
