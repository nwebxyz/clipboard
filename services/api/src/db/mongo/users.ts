import { create } from '@bufbuild/protobuf';
import { timestampFromDate } from '@bufbuild/protobuf/wkt';
import { UserSchema } from '@clipboard/proto-gen';
import { type Db, MongoServerError } from 'mongodb';
import { fromRecord, toRecord } from '../../stores/records';
import type { UserStore } from '../../stores/users';

/** Collection `users`: the record's `id` is the document's `_id`. */
interface UserDocument {
  _id: string;
  [field: string]: unknown;
}

const DUPLICATE_KEY = 11000;

export function mongoUserStore(db: Db): UserStore {
  const users = db.collection<UserDocument>('users');

  async function upsert(record: Record<string, unknown>) {
    const { id, ...fields } = record;
    return users.findOneAndUpdate(
      { _id: id as string },
      { $setOnInsert: fields },
      { upsert: true, returnDocument: 'after' },
    );
  }

  return {
    async getOrCreate(userId, defaultTier) {
      const now = timestampFromDate(new Date());
      const record = toRecord(
        UserSchema,
        create(UserSchema, {
          id: userId,
          tier: defaultTier,
          createdAt: now,
          updatedAt: now,
        }),
      );
      let doc: UserDocument | null;
      try {
        doc = await upsert(record);
      } catch (err) {
        // Two first calls at once: one upsert loses on _id; the user exists now.
        if (!(err instanceof MongoServerError && err.code === DUPLICATE_KEY)) {
          throw err;
        }
        doc = await users.findOne({ _id: userId });
      }
      if (doc === null) {
        throw new Error('User missing after upsert');
      }
      const { _id, ...fields } = doc;
      return fromRecord(UserSchema, { ...fields, id: _id });
    },
  };
}
