import { Binary, UUID } from 'mongodb';
import { v7 } from 'uuid';

export const newId = (): string => v7();

/**
 * The smallest UUIDv7 of a millisecond: ids made at or after `date` compare
 * `>=` to it (as strings, and in `_id` order).
 */
export function firstIdAt(date: Date): string {
  const hex = date.getTime().toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-000000000000`;
}
export const toUuid = (id: string): UUID => new UUID(id);
const isUuidBinary = (value: unknown): value is Binary =>
  value instanceof Binary ||
  typeof (value as { toUUID?: unknown } | null)?.toUUID === 'function';

export const uuidStr = (value: unknown): string =>
  isUuidBinary(value) ? value.toUUID().toHexString() : String(value);

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * Mirrors Mongoose's UUID cast format (version nibble 0-9, variant 8-b). Guards
 * casts: a malformed id is "not found", never a Mongoose CastError.
 */
export const isUuid = (value: string): boolean => UUID_PATTERN.test(value);

export const UUID_V7_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** An id `newId` can produce (lowercase, version 7), as the token readers require. */
export const isUuidV7 = (value: string): boolean => UUID_V7_PATTERN.test(value);

/** A SHA-256 digest as lowercase hex. */
export const HEX_SHA256 = /^[0-9a-f]{64}$/;
