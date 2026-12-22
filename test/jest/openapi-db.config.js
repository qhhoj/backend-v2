/**
 * The OpenAPI tests that boot the app, so they need MongoDB and Redis. They run
 * only locally.
 */
const base = require('./openapi.config');
const shared = require('./shared');

module.exports = {
  ...base,
  moduleNameMapper: {
    ...shared.moduleNameMapper,
    '^@scalar/fastify-api-reference$': require.resolve('./scalar-stub'),
  },
  testRegex: '.*/(openapi\\.e2e-spec|[^/]+\\.openapi-e2e-spec)\\.ts$',
  globalSetup: require.resolve('./require-redis'),
  globalTeardown: require.resolve('./global-teardown'),
};
