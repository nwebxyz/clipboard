import {
  create,
  type DescField,
  type DescMessage,
  type MessageShape,
  ScalarType,
} from '@bufbuild/protobuf';
import {
  type Timestamp,
  timestampDate,
  timestampFromDate,
} from '@bufbuild/protobuf/wkt';
import { Tier } from '@clipboard/proto-gen';

/*
 * How a proto message is stored in the database (packages/proto rule 8):
 * fields named as in the proto, enums by value name, google.protobuf.Timestamp
 * as a native date, bytes as bytes. The same record goes to PostgreSQL
 * (columns) and MongoDB (a document); systems outside this repo that write a
 * record use the same form.
 */

type StoredRecord = Record<string, unknown>;

const TIMESTAMP = 'google.protobuf.Timestamp';

/** A message as a database record. Unset message fields are left out. */
export function toRecord<Desc extends DescMessage>(
  schema: Desc,
  message: MessageShape<Desc>,
): StoredRecord {
  const record: StoredRecord = {};
  const source = message as unknown as Record<string, unknown>;
  for (const field of schema.fields) {
    const value = readField(source, field);
    if (value === undefined) {
      continue;
    }
    record[field.name] = encode(field, value);
  }
  return record;
}

/** A database record as a message. Unknown fields and enum names are ignored. */
export function fromRecord<Desc extends DescMessage>(
  schema: Desc,
  record: StoredRecord,
): MessageShape<Desc> {
  const init: Record<string, unknown> = {};
  for (const field of schema.fields) {
    const value = record[field.name];
    if (value === undefined || value === null) {
      continue;
    }
    const decoded = decode(field, value);
    if (decoded === undefined) {
      continue;
    }
    if (field.oneof) {
      init[field.oneof.localName] = { case: field.localName, value: decoded };
    } else {
      init[field.localName] = decoded;
    }
  }
  return create(schema, init as never);
}

/** The tier limits apply to: a stored free or paid tier, else the default. */
export function tierName(
  tier: Tier,
  defaultTier: 'free' | 'paid',
): 'free' | 'paid' {
  if (tier === Tier.FREE) {
    return 'free';
  }
  if (tier === Tier.PAID) {
    return 'paid';
  }
  return defaultTier;
}

function readField(source: Record<string, unknown>, field: DescField): unknown {
  if (!field.oneof) {
    return source[field.localName];
  }
  const oneof = source[field.oneof.localName] as
    { case?: string; value?: unknown } | undefined;
  return oneof?.case === field.localName ? oneof.value : undefined;
}

function encode(field: DescField, value: unknown): unknown {
  switch (field.fieldKind) {
    case 'scalar':
      return value;
    case 'enum':
      return enumName(field.enum.values, value as number);
    case 'message':
      return encodeMessage(field.message, value);
    case 'list':
      return (value as unknown[]).map((v) =>
        field.listKind === 'enum'
          ? enumName(field.enum.values, v as number)
          : field.listKind === 'message'
            ? encodeMessage(field.message, v)
            : v,
      );
    case 'map':
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [
          k,
          field.mapKind === 'enum'
            ? enumName(field.enum.values, v as number)
            : field.mapKind === 'message'
              ? encodeMessage(field.message, v)
              : v,
        ]),
      );
  }
}

function decode(field: DescField, value: unknown): unknown {
  switch (field.fieldKind) {
    case 'scalar':
      return decodeScalar(field.scalar, value);
    case 'enum':
      return enumNumber(field.enum.values, value);
    case 'message':
      return decodeMessage(field.message, value);
    case 'list':
      return Array.isArray(value)
        ? value
            .map((v) =>
              field.listKind === 'enum'
                ? enumNumber(field.enum.values, v)
                : field.listKind === 'message'
                  ? decodeMessage(field.message, v)
                  : decodeScalar(field.scalar, v),
            )
            .filter((v) => v !== undefined)
        : undefined;
    case 'map':
      return typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(([k, v]) => [
              k,
              field.mapKind === 'enum'
                ? enumNumber(field.enum.values, v)
                : field.mapKind === 'message'
                  ? decodeMessage(field.message, v)
                  : decodeScalar(field.scalar, v),
            ]),
          )
        : undefined;
  }
}

function encodeMessage(desc: DescMessage, value: unknown): unknown {
  return desc.typeName === TIMESTAMP
    ? timestampDate(value as Timestamp)
    : toRecord(desc, value as never);
}

function decodeMessage(desc: DescMessage, value: unknown): unknown {
  if (desc.typeName === TIMESTAMP) {
    const date =
      value instanceof Date ? value : new Date(value as string | number);
    return Number.isNaN(date.getTime()) ? undefined : timestampFromDate(date);
  }
  return typeof value === 'object' && value !== null
    ? fromRecord(desc, value as StoredRecord)
    : undefined;
}

function decodeScalar(type: ScalarType, value: unknown): unknown {
  switch (type) {
    case ScalarType.BYTES:
      // MongoDB returns a Binary, whose bytes are in `buffer`.
      if (value instanceof Uint8Array) {
        return new Uint8Array(value);
      }
      if (
        typeof value === 'object' &&
        value !== null &&
        (value as { buffer?: unknown }).buffer instanceof Uint8Array
      ) {
        return new Uint8Array((value as { buffer: Uint8Array }).buffer);
      }
      return undefined;
    case ScalarType.INT64:
    case ScalarType.UINT64:
    case ScalarType.SINT64:
    case ScalarType.FIXED64:
    case ScalarType.SFIXED64:
      // PostgreSQL returns bigint columns as strings, MongoDB as Long.
      try {
        return BigInt(String(value));
      } catch {
        return undefined;
      }
    default:
      return value;
  }
}

function enumName(
  values: readonly { name: string; number: number }[],
  number: number,
): string | number {
  return values.find((v) => v.number === number)?.name ?? number;
}

function enumNumber(
  values: readonly { name: string; number: number }[],
  stored: unknown,
): number {
  if (typeof stored === 'number') {
    return stored;
  }
  return values.find((v) => v.name === stored)?.number ?? 0;
}
