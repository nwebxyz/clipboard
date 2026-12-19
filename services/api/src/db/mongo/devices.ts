import { DeviceInfoSchema, DeviceRecordSchema } from '@clipboard/proto-gen';
import { type Db, MongoServerError } from 'mongodb';
import type { DeviceStore } from '../../stores/devices';
import { fromRecord, toRecord } from '../../stores/records';

/** Collection `devices`: the record's `id` is the document's `_id`. */
interface DeviceDocument {
  _id: string;
  [field: string]: unknown;
}

const DUPLICATE_KEY = 11000;

/** The store, once its index on (user_id, created_at) exists. */
export async function mongoDeviceStore(db: Db): Promise<DeviceStore> {
  const devices = db.collection<DeviceDocument>('devices');
  await devices.createIndex({ user_id: 1, created_at: 1 });

  const read = (doc: DeviceDocument) => {
    const { _id, ...fields } = doc;
    return fromRecord(DeviceRecordSchema, { ...fields, id: _id });
  };
  const get = async (id: string) => {
    const doc = await devices.findOne({ _id: id });
    return doc === null ? undefined : read(doc);
  };

  return {
    get,

    async listByUser(userId) {
      const docs = await devices
        .find({ user_id: userId })
        .sort({ created_at: 1, _id: 1 })
        .toArray();
      return docs.map(read);
    },

    async countByUser(userId) {
      return devices.countDocuments({ user_id: userId });
    },

    async create(record) {
      const { id, ...fields } = toRecord(DeviceRecordSchema, record);
      try {
        await devices.insertOne({ _id: id as string, ...fields });
        return { created: true, record };
      } catch (err) {
        if (!(err instanceof MongoServerError && err.code === DUPLICATE_KEY)) {
          throw err;
        }
        const stored = await get(record.id);
        if (stored === undefined) {
          throw new Error('Device missing after insert');
        }
        return { created: false, record: stored };
      }
    },

    async refreshInfo(id, info, at) {
      const { type, os, client } = toRecord(DeviceInfoSchema, info);
      const doc = await devices.findOneAndUpdate(
        {
          _id: id,
          $or: [
            { 'info.type': { $ne: type } },
            { 'info.os': { $ne: os } },
            { 'info.client': { $ne: client } },
          ],
        },
        {
          $set: {
            'info.type': type,
            'info.os': os,
            'info.client': client,
            updated_at: at,
          },
        },
        { returnDocument: 'after' },
      );
      return doc === null ? get(id) : read(doc);
    },

    async rename(userId, id, name, at) {
      const doc = await devices.findOneAndUpdate(
        { _id: id, user_id: userId },
        { $set: { 'info.name': name, updated_at: at } },
        { returnDocument: 'after' },
      );
      return doc === null ? undefined : read(doc);
    },

    async remove(userId, id) {
      const { deletedCount } = await devices.deleteOne({
        _id: id,
        user_id: userId,
      });
      return deletedCount > 0;
    },

    async touchLastSeen(id, at) {
      await devices.updateOne({ _id: id }, { $set: { last_seen_at: at } });
    },
  };
}
