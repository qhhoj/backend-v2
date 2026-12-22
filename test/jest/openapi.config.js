/**
 * The static OpenAPI tests, with the swagger plugin applied. The plugin reads
 * types, so `isolatedModules` is off. No database or Redis is allowed.
 */
const shared = require('./shared');
const [swagger] = require('../../nest-cli.json').compilerOptions.plugins;

module.exports = {
  ...shared,
  rootDir: '../..',
  // ESM-only and irrelevant to the schemas: swapped for a no-op plugin (the main suite exercises /api/docs).
  moduleNameMapper: {
    ...shared.moduleNameMapper,
    ...require('../no-services'),
    '^@scalar/fastify-api-reference$': require.resolve('./scalar-stub'),
  },
  testRegex: '.*\\.openapi-spec\\.ts$',
  transform: {
    // One entry for our files and the ESM packages: ts-jest applies the options of its first entry to every entry.
    '\\.ts$|/node_modules/.+\\.js$': [
      'ts-jest',
      {
        tsconfig: 'tsconfig.openapi.json',
        astTransformers: {
          before: [
            {
              path: require.resolve('./swagger-transformer'),
              options: swagger.options,
            },
          ],
        },
      },
    ],
  },
};
