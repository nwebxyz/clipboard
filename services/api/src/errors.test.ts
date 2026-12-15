import {
  AccessError_Reason,
  AccessErrorSchema,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  DeviceError_Reason,
  DeviceErrorSchema,
  ItemError_Reason,
  ItemErrorSchema,
  StreamError_Reason,
  StreamErrorSchema,
} from '@clipboard/proto-gen';
import { Code } from '@connectrpc/connect';
import { describe, expect, test } from 'vitest';
import {
  accessError,
  clipboardError,
  deviceError,
  itemError,
  rateLimited,
  streamError,
  unauthenticated,
  unavailable,
} from './errors';

/*
 * Every error a client acts on carries its domain's typed detail (proto rule
 * 7); the bare ones carry none, which is how the client tells them apart.
 */

describe('accessError', () => {
  test('a blocked IP: permission_denied with a fixed message', () => {
    const err = accessError(AccessError_Reason.IP_BLOCKED);
    expect(err.code).toBe(Code.PermissionDenied);
    expect(err.rawMessage).toBe('Access from your network is blocked.');
    expect(err.findDetails(AccessErrorSchema)[0]?.reason).toBe(
      AccessError_Reason.IP_BLOCKED,
    );
  });

  test('login required: permission_denied with a fixed message', () => {
    const err = accessError(AccessError_Reason.LOGIN_REQUIRED);
    expect(err.code).toBe(Code.PermissionDenied);
    expect(err.rawMessage).toBe('Log in to start a clipboard or add an item.');
    expect(err.findDetails(AccessErrorSchema)[0]?.reason).toBe(
      AccessError_Reason.LOGIN_REQUIRED,
    );
  });
});

test('deviceError carries its reason', () => {
  const err = deviceError(
    Code.Unauthenticated,
    DeviceError_Reason.DEVICE_SECRET_INVALID,
    'Missing or malformed device secret.',
  );
  expect(err.code).toBe(Code.Unauthenticated);
  expect(err.rawMessage).toBe('Missing or malformed device secret.');
  expect(err.findDetails(DeviceErrorSchema)[0]?.reason).toBe(
    DeviceError_Reason.DEVICE_SECRET_INVALID,
  );
});

test('streamError carries its reason', () => {
  const err = streamError(
    Code.ResourceExhausted,
    StreamError_Reason.STREAM_LIMIT,
    'Too many open tabs on this network.',
  );
  expect(err.code).toBe(Code.ResourceExhausted);
  expect(err.findDetails(StreamErrorSchema)[0]?.reason).toBe(
    StreamError_Reason.STREAM_LIMIT,
  );
});

test('clipboardError carries its reason', () => {
  const err = clipboardError(
    Code.NotFound,
    ClipboardError_Reason.CLOSED,
    'This clipboard has closed.',
  );
  expect(err.code).toBe(Code.NotFound);
  expect(err.findDetails(ClipboardErrorSchema)[0]?.reason).toBe(
    ClipboardError_Reason.CLOSED,
  );
});

describe('itemError', () => {
  test('carries its reason and the missing parts', () => {
    const err = itemError(
      Code.FailedPrecondition,
      ItemError_Reason.UPLOAD_INCOMPLETE,
      'Some parts are missing.',
      [2, 3],
    );
    expect(err.code).toBe(Code.FailedPrecondition);
    const detail = err.findDetails(ItemErrorSchema)[0];
    expect(detail?.reason).toBe(ItemError_Reason.UPLOAD_INCOMPLETE);
    expect(detail?.missingParts).toEqual([2, 3]);
  });

  test('without missing parts the list is empty', () => {
    const err = itemError(
      Code.ResourceExhausted,
      ItemError_Reason.TOO_LARGE,
      'This file is over your limit.',
    );
    expect(err.findDetails(ItemErrorSchema)[0]?.missingParts).toEqual([]);
  });
});

describe('bare errors carry no detail', () => {
  test('rateLimited', () => {
    const err = rateLimited();
    expect(err.code).toBe(Code.ResourceExhausted);
    expect(err.rawMessage).toBe('Too many requests. Try again later.');
    expect(err.details).toEqual([]);
  });

  test('unauthenticated is about the login token', () => {
    const err = unauthenticated();
    expect(err.code).toBe(Code.Unauthenticated);
    expect(err.rawMessage).toBe('Log in again.');
    expect(err.details).toEqual([]);
  });

  test('unavailable', () => {
    const err = unavailable();
    expect(err.code).toBe(Code.Unavailable);
    expect(err.details).toEqual([]);
  });
});
