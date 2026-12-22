import type { Connection } from 'mongoose';
import { SCHEMAS } from './schemas/models';

/**
 * The deploy runs this before the restart, so hinted reads find their indexes.
 * It drops nothing, because the running version may still hint an old index.
 */
export async function buildIndexes(connection: Connection): Promise<void> {
  for (const { name, schema } of SCHEMAS) {
    const model = connection.model(name, schema);
    try {
      await model.createIndexes();
    } catch (error) {
      throw new Error(indexBuildFailure(model.collection.name, error));
    }
  }
}

/**
 * What the deploy log may show of a failed build: the collection, the index and
 * the error code. Never the server's message, which quotes the duplicated value
 * (`dup key: { … }`) into a public log.
 */
export function indexBuildFailure(collection: string, error: unknown): string {
  const { code, codeName, message } = error as {
    code?: unknown;
    codeName?: unknown;
    message?: unknown;
  };
  const index =
    typeof message === 'string'
      ? (/\bindex: ([\w.$-]+)/.exec(message)?.[1] ?? 'unknown')
      : 'unknown';
  const reason = typeof codeName === 'string' ? codeName : 'error';
  return `index build failed on ${collection}, index ${index}: ${reason} (code ${typeof code === 'number' ? code : 'unknown'})`;
}
