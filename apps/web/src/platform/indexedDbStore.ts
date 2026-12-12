import type { DeviceStore, StoredDevice } from '../client/identity.js';

const STORE = 'device';
const KEY = 'self';

/**
 * Keeps the device in IndexedDB so it survives a reload. The signing key is
 * saved as a `CryptoKey`: browsers structured-clone a non-extractable key
 * without ever exposing its bytes. Tested by hand in a browser (jsdom has no
 * IndexedDB).
 */
export function createIndexedDbDeviceStore(
  dbName = 'clipboard.now',
): DeviceStore {
  let database: Promise<IDBDatabase> | undefined;

  function open(): Promise<IDBDatabase> {
    database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(dbName, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((err: unknown) => {
      // Try again on the next call.
      database = undefined;
      throw err;
    });
    return database;
  }

  return {
    async load() {
      const transaction = (await open()).transaction(STORE, 'readonly');
      const request = transaction.objectStore(STORE).get(KEY);
      return new Promise((resolve, reject) => {
        request.onsuccess = () =>
          resolve((request.result as StoredDevice | undefined) ?? null);
        request.onerror = () => reject(request.error);
      });
    },
    async update(fn) {
      const transaction = (await open()).transaction(STORE, 'readwrite');
      const devices = transaction.objectStore(STORE);
      const read = devices.get(KEY);
      // One readwrite transaction: no other tab reads or writes the device
      // between the get and the put.
      let stored: StoredDevice | undefined;
      let failure: unknown;
      read.onsuccess = () => {
        try {
          stored = fn((read.result as StoredDevice | undefined) ?? null);
          devices.put(stored, KEY);
        } catch (err) {
          failure = err;
          transaction.abort();
        }
      };
      return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve(stored as StoredDevice);
        transaction.onabort = () => reject(failure ?? transaction.error);
      });
    },
    async save(d) {
      const transaction = (await open()).transaction(STORE, 'readwrite');
      transaction.objectStore(STORE).put(d, KEY);
      // Done when the transaction commits, not when the request succeeds. A
      // failed request aborts the transaction.
      return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
    },
  };
}
