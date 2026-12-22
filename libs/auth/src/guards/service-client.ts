import type { IntegrationScope } from '@libs/database';

/**
 * An integration client on a `@ServiceOnly()` route. It is not a `Principal`:
 * it has no session or own rights, and the rights of `actsAs` bound what it may
 * do.
 */
export interface ServiceClientPrincipal {
  clientId: string;
  name: string;
  scopes: readonly IntegrationScope[];
  actsAs: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    serviceClient?: ServiceClientPrincipal;
  }
}
