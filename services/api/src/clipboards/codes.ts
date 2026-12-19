import { fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  type ClipboardCodeRecord,
  ClipboardCodeRecordSchema,
} from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import { claimedCode, type CodeStore, tombstoneOf } from '../stores/codes';
import type { Clock } from '../stores/presence';

/*
 * Clipboard codes on Redis (docs/clipboards.md). Keys, under a prefix:
 *
 *   <p>:code:<code>   ClipboardCodeRecord, binary proto, PX until it may be reused
 *
 * Claiming is SET NX, so two clipboards never get one code. Retiring and
 * releasing compare the stored bytes first, so they only ever touch the code
 * of the clipboard that asks.
 */

/** KEYS: code. ARGV: old bytes, new bytes (empty: delete), px. */
const SWAP = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == '' then
  redis.call('DEL', KEYS[1])
else
  redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
end
return 1
`;

/** How often a compare-and-set is tried before giving up. */
const SWAP_TRIES = 16;

export function redisCodeStore(
  redis: RedisClientType,
  options: { prefix?: string; clock?: Clock } = {},
): CodeStore {
  const prefix = options.prefix ?? 'clipboard';
  const clock = options.clock ?? Date.now;
  const binary = redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  const key = (code: string) => `${prefix}:code:${code}`;
  const encode = (record: ClipboardCodeRecord) =>
    Buffer.from(toBinary(ClipboardCodeRecordSchema, record));

  async function read(
    code: string,
  ): Promise<{ bytes: Buffer; record: ClipboardCodeRecord } | undefined> {
    const bytes = (await binary.get(key(code))) as Buffer | null;
    if (bytes === null) {
      return undefined;
    }
    return { bytes, record: fromBinary(ClipboardCodeRecordSchema, bytes) };
  }

  /** Replaces the clipboard's own record with `next` (undefined: deletes it). */
  async function swap(
    code: string,
    clipboardId: string,
    next: (record: ClipboardCodeRecord) => ClipboardCodeRecord | undefined,
    px: number,
  ): Promise<void> {
    for (let i = 0; i < SWAP_TRIES; i++) {
      const current = await read(code);
      if (current?.record.clipboardId !== clipboardId) {
        return;
      }
      const replacement = next(current.record);
      const swapped = await redis.eval(SWAP, {
        keys: [key(code)],
        arguments: [
          current.bytes,
          replacement === undefined ? '' : encode(replacement),
          String(Math.max(1, Math.ceil(px))),
        ],
      });
      if (swapped === 1) {
        return;
      }
    }
    throw new Error('Clipboard code kept changing');
  }

  return {
    async claim(code, clipboardId, keepUntil) {
      const now = clock();
      const set = await redis.set(
        key(code),
        encode(claimedCode(code, clipboardId, now)),
        {
          condition: 'NX',
          expiration: {
            type: 'PX',
            value: Math.max(1, Math.ceil(keepUntil - now)),
          },
        },
      );
      return set !== null;
    },

    async get(code) {
      return (await read(code))?.record;
    },

    retire(code, clipboardId, until) {
      return swap(
        code,
        clipboardId,
        (record) => tombstoneOf(record, until),
        until - clock(),
      );
    },

    release(code, clipboardId) {
      return swap(code, clipboardId, () => undefined, 1);
    },
  };
}
