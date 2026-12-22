/**
 * Specs that need MongoDB or Redis (`*.db.spec.ts`, `*.e2e-spec.ts`). One in-memory replica set serves the whole run
 * (global-setup.js); Redis comes from TEST_REDIS_URL. CI runs them on main, not on pull requests.
 */
const shared = require('./shared');

module.exports = {
  ...shared,
  rootDir: '../..',
  testRegex: '.*\\.(db\\.spec|e2e-spec)\\.ts$',
  testPathIgnorePatterns: [
    ...shared.testPathIgnorePatterns,
    '/openapi\\.e2e-spec\\.ts$',
  ],
  globalSetup: '<rootDir>/test/jest/global-setup.js',
  globalTeardown: '<rootDir>/test/jest/global-teardown.js',
};
