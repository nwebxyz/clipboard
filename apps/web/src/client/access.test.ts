import { Code, ConnectError } from '@connectrpc/connect';
import {
  AccessError_Reason,
  AccessErrorSchema,
  DeviceError_Reason,
  DeviceErrorSchema,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { accessReasonOf, createAccessGate } from './access.js';

describe('createAccessGate', () => {
  test('starts open and tells every listener once when it is blocked', () => {
    const gate = createAccessGate();
    const a = vi.fn();
    const b = vi.fn();
    gate.onBlocked(a);
    gate.onBlocked(b);
    expect(gate.blocked).toBe(false);
    expect(a).not.toHaveBeenCalled();

    gate.markBlocked();
    gate.markBlocked();
    expect(gate.blocked).toBe(true);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  test('already reads as blocked inside a listener', () => {
    const gate = createAccessGate();
    let seen: boolean | undefined;
    gate.onBlocked(() => {
      seen = gate.blocked;
    });
    gate.markBlocked();
    expect(seen).toBe(true);
  });

  test('an unsubscribed listener is not told', () => {
    const gate = createAccessGate();
    const listener = vi.fn();
    const unsubscribe = gate.onBlocked(listener);
    unsubscribe();
    unsubscribe();
    gate.markBlocked();
    expect(listener).not.toHaveBeenCalled();
  });

  test('a listener added after the block is not called: read blocked instead', () => {
    const gate = createAccessGate();
    gate.markBlocked();
    const listener = vi.fn();
    gate.onBlocked(listener);
    gate.markBlocked();
    expect(listener).not.toHaveBeenCalled();
    expect(gate.blocked).toBe(true);
  });

  test('a listener that unsubscribes itself does not skip the others', () => {
    const gate = createAccessGate();
    const later = vi.fn();
    const unsubscribe = gate.onBlocked(() => unsubscribe());
    gate.onBlocked(later);
    gate.markBlocked();
    expect(later).toHaveBeenCalledTimes(1);
  });
});

describe('accessReasonOf', () => {
  test('reads the AccessError reason of a ConnectError', () => {
    for (const reason of [
      AccessError_Reason.IP_BLOCKED,
      AccessError_Reason.LOGIN_REQUIRED,
    ]) {
      const err = new ConnectError('x', Code.PermissionDenied, undefined, [
        { desc: AccessErrorSchema, value: { reason } },
      ]);
      expect(accessReasonOf(err)).toBe(reason);
    }
  });

  test('is undefined for anything else', () => {
    expect(
      accessReasonOf(new ConnectError('x', Code.Internal)),
    ).toBeUndefined();
    expect(
      accessReasonOf(
        new ConnectError('x', Code.PermissionDenied, undefined, [
          {
            desc: DeviceErrorSchema,
            value: { reason: DeviceError_Reason.REGISTERED_TO_ANOTHER_USER },
          },
        ]),
      ),
    ).toBeUndefined();
    expect(accessReasonOf(new Error('x'))).toBeUndefined();
    expect(accessReasonOf('x')).toBeUndefined();
    expect(accessReasonOf(undefined)).toBeUndefined();
  });
});
