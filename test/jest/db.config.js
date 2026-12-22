/**
 * Tests that need MongoDB or Redis. One in-memory replica set serves the run
 * and Redis comes from TEST_REDIS_URL. CI does not run them on pull requests.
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
