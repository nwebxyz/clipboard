import type { Bytes } from './units';

/*
 * Bounds the contracts set (packages/proto): the most a field may hold, which
 * the API checks and a client keeps to. Not env vars: changing one changes
 * the contract.
 */

/**
 * Upload URLs one call carries at most: GetUploadUrls asks for at most this
 * many (UploadUrlsRequest.count), and a CreateItem or GetUploadUrls answer
 * holds no more (item/v1/public_service.proto; docs/items.md, "Contracts").
 */
export const UPLOAD_URLS_PER_CALL_MAX = 100;

/**
 * A wrapped content key, at most (CreateItemRequest.Key.wrapped_key and
 * AddItemKeysRequest.Key.wrapped_key in item/v1/public_service.proto,
 * ItemRecord's readers in item/v1/item.proto; docs/items.md, "Keeping
 * anonymous tabs from flooding the API").
 */
export const WRAPPED_KEY_MAX_SIZE: Bytes = 128;

/**
 * A signature on a clipboard key, at most: CreateClipboardRequest's
 * owner_key_signature and RevealJoinRequest's key_signature in
 * clipboard/v1/public_service.proto. What they sign: docs/joining.md, "The
 * signatures".
 */
export const SIGNATURE_MAX_SIZE: Bytes = 128;

/**
 * A device name has this many characters (code points), counted after
 * trimming: DeviceInfo.name in device/v1/device.proto. The API refuses
 * others with invalid_argument (docs/devices.md, "Renaming").
 */
export const DEVICE_NAME_MIN_LENGTH = 1;
export const DEVICE_NAME_MAX_LENGTH = 64;
