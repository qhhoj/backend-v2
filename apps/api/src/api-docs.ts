import { NestFastifyApplication } from '@nestjs/platform-fastify';
import scalarApiReference from '@scalar/fastify-api-reference';
import { OPENAPI_PATH } from './openapi';

/**
 * Serves the API reference at `GET /api/docs/`. The script comes from the api
 * and the document URL is relative, so the page works on every host.
 */
export function setupApiDocs(app: NestFastifyApplication): void {
  void app
    .getHttpAdapter()
    .getInstance()
    .register(scalarApiReference, {
      routePrefix: '/api/docs',
      configuration: {
        url: OPENAPI_PATH,
        pageTitle: 'QHHOJ API',
        withDefaultFonts: false,
      },
    });
}
