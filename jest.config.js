/**
 * Unit specs (`*.spec.ts`), the only ones a pull request runs. ioredis and mongodb-memory-server are stubs that throw,
 * so a spec that needs a service fails at once: name it `*.db.spec.ts` or `*.e2e-spec.ts` (test/jest/db.config.js).
 */
const shared = require('./test/jest/shared');

module.exports = {
  ...shared,
  rootDir: '.',
  testRegex: '.*\\.spec\\.ts$',
  testPathIgnorePatterns: [
    ...shared.testPathIgnorePatterns,
    '\\.db\\.spec\\.ts$',
  ],
  moduleNameMapper: {
    ...shared.moduleNameMapper,
    ...require('./test/no-services'),
  },
};
