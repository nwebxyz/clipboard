import { describe, expect, test } from 'vitest';
import { type TrustedDevice, trustState } from './trust.js';

const keyA = new Uint8Array(32).fill(1);
const keyB = new Uint8Array(32).fill(2);

const trusted: TrustedDevice[] = [
  { deviceId: 'dev-mango', signingPublicKey: keyA, name: 'Mango' },
  { deviceId: 'dev-kiwi', signingPublicKey: keyB, name: 'Kiwi' },
];

describe('trustState', () => {
  test('the same device with the same key is trusted', () => {
    expect(
      trustState(
        { id: 'dev-mango', signingPublicKey: new Uint8Array(keyA) },
        trusted,
      ),
    ).toBe('trusted');
  });

  test('a device that is not on the list is new', () => {
    expect(
      trustState({ id: 'dev-plum', signingPublicKey: keyA }, trusted),
    ).toBe('new');
  });

  test('an empty trusted list makes every device new', () => {
    expect(trustState({ id: 'dev-mango', signingPublicKey: keyA }, [])).toBe(
      'new',
    );
  });

  test('a known device with another key has a changed key', () => {
    expect(
      trustState({ id: 'dev-mango', signingPublicKey: keyB }, trusted),
    ).toBe('key-changed');
  });

  test('a key that differs in its last byte only still counts as changed', () => {
    const almost = new Uint8Array(keyA);
    almost[31] = 9;
    expect(
      trustState({ id: 'dev-mango', signingPublicKey: almost }, trusted),
    ).toBe('key-changed');
  });

  test('a key of another length counts as changed', () => {
    expect(
      trustState(
        { id: 'dev-mango', signingPublicKey: new Uint8Array(31).fill(1) },
        trusted,
      ),
    ).toBe('key-changed');
  });

  test("another device's key does not make a new device trusted", () => {
    // dev-plum shows Kiwi's key: it's still a device nobody trusted.
    expect(
      trustState({ id: 'dev-plum', signingPublicKey: keyB }, trusted),
    ).toBe('new');
  });

  test('a device listed twice is trusted only if every entry has its key', () => {
    const twice: TrustedDevice[] = [
      { deviceId: 'dev-mango', signingPublicKey: keyA, name: 'Mango' },
      { deviceId: 'dev-mango', signingPublicKey: keyB, name: 'Mango' },
    ];
    expect(trustState({ id: 'dev-mango', signingPublicKey: keyA }, twice)).toBe(
      'key-changed',
    );
  });
});
