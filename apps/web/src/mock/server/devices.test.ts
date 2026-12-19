import { Code } from '@connectrpc/connect';
import { SUGGESTED_HOSTED_MAX_DEVICES } from '@clipboard/config';
import {
  generateClipboardKeyPair,
  generateDeviceSecret,
  generateSigningKeyPair,
  keyCommitment,
  randomBytes,
} from '@clipboard/crypto';
import {
  Clipboard_KeyAlgorithm,
  Clipboard_Viewer,
  ClipboardError_Reason,
  ClipboardErrorSchema,
  Device_KeyAlgorithm,
  DeviceError_Reason,
  DeviceErrorSchema,
  Member_Via,
  Tier,
} from '@clipboard/proto-gen';
import { describe, expect, test, vi } from 'vitest';
import { type RawTab, rejection, setup } from '../testing/raw';

/* AuthDeviceService, "My devices" and the ACCOUNT way in, on raw calls. */

const SAM = { id: 'sam', name: 'Sam', tier: Tier.FREE };
const ALEX = { id: 'alex', name: 'Alex', tier: Tier.FREE };

function world() {
  const w = setup();
  const sam = w.server.users.add(SAM);
  const alex = w.server.users.add(ALEX);
  /** A device of `token`'s user, registered with a fresh signing key. */
  async function registered(
    token = sam,
    secret = generateDeviceSecret(),
    ip = '192.0.2.1',
  ) {
    const d = w.device(secret, ip, token);
    const signing = await generateSigningKeyPair();
    const device = await d.auth.createDevice({
      info: { name: 'Desk' },
      signingPublicKey: signing.publicKey,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });
    return { ...d, signing, device };
  }
  return { ...w, sam, alex, registered };
}

/** The tab's last "My devices". */
const myDevices = (tab: RawTab) =>
  tab.events
    .flatMap((e) => (e.event.case === 'presence' ? [e.event.value] : []))
    .at(-1)?.myDevices ?? [];

const lastClipboard = (tab: RawTab, id: string) =>
  tab
    .clipboardEvents()
    .filter((c) => c.id === id)
    .at(-1);

describe('AuthDeviceService', () => {
  test('CreateDevice needs a login, and is idempotent for the same key', async () => {
    const { device, registered } = world();
    const signing = await generateSigningKeyPair();
    const unauth = await rejection(
      device().auth.createDevice({
        signingPublicKey: signing.publicKey,
        signingAlgorithm: Device_KeyAlgorithm.ED25519,
      }),
    );
    expect(unauth.code).toBe(Code.Unauthenticated);

    const d = await registered();
    const again = await d.auth.createDevice({
      info: { name: 'Another name' },
      signingPublicKey: d.signing.publicKey,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });
    expect(again.id).toBe(d.device.id);
    // The registered name stays: renaming is UpdateDevice's.
    expect(again.info?.name).toBe('Desk');
    expect((await d.auth.getDevices({})).devices).toHaveLength(1);
  });

  test('a device ID never changes its signing key or its account', async () => {
    const { alex, registered, device } = world();
    const secret = generateDeviceSecret();
    const d = await registered(undefined, secret);
    const changed = await rejection(
      d.auth.createDevice({
        info: { name: 'Desk' },
        signingPublicKey: randomBytes(32),
        signingAlgorithm: Device_KeyAlgorithm.ED25519,
      }),
    );
    expect(changed.code).toBe(Code.FailedPrecondition);
    expect(changed.findDetails(DeviceErrorSchema)[0]?.reason).toBe(
      DeviceError_Reason.SIGNING_KEY_CHANGED,
    );

    // The same browser, logged in as someone else.
    const asAlex = device(secret, '192.0.2.1', alex);
    const taken = await rejection(
      asAlex.auth.createDevice({
        info: { name: 'Desk' },
        signingPublicKey: d.signing.publicKey,
        signingAlgorithm: Device_KeyAlgorithm.ED25519,
      }),
    );
    expect(taken.code).toBe(Code.PermissionDenied);
    expect(taken.findDetails(DeviceErrorSchema)[0]?.reason).toBe(
      DeviceError_Reason.REGISTERED_TO_ANOTHER_USER,
    );
  });

  test('CreateDevice refuses a name outside 1 to 64 characters, counted trimmed, and keeps it trimmed', async () => {
    const { device, sam } = world();
    const signing = await generateSigningKeyPair();
    const d = device(generateDeviceSecret(), '192.0.2.1', sam);
    const create = (name: string) =>
      d.auth.createDevice({
        info: { name },
        signingPublicKey: signing.publicKey,
        signingAlgorithm: Device_KeyAlgorithm.ED25519,
      });
    for (const name of ['', '   ', 'x'.repeat(65)]) {
      expect((await rejection(create(name))).code).toBe(Code.InvalidArgument);
    }
    expect((await create('  Desk  ')).info?.name).toBe('Desk');
  });

  test('an account has at most LIMIT_FREE_MAX_DEVICES devices', async () => {
    const { registered } = world();
    for (let i = 0; i < SUGGESTED_HOSTED_MAX_DEVICES.free; i++) {
      await registered();
    }
    const err = await rejection(registered());
    expect(err.code).toBe(Code.ResourceExhausted);
    expect(err.findDetails(DeviceErrorSchema)[0]?.reason).toBe(
      DeviceError_Reason.DEVICE_LIMIT,
    );
  });

  test('renaming and removing only the caller account devices, shown in My devices', async () => {
    const { alex, registered } = world();
    const desk = await registered();
    const phone = await registered();
    const tab = await desk.tab();
    await vi.waitFor(() => expect(myDevices(tab)).toHaveLength(2));
    expect(myDevices(tab).find((d) => d.id === desk.device.id)?.online).toBe(
      true,
    );
    expect(myDevices(tab).find((d) => d.id === phone.device.id)?.online).toBe(
      false,
    );

    await desk.auth.updateDevice({ id: phone.device.id, name: 'Phone' });
    await vi.waitFor(() =>
      expect(
        myDevices(tab).find((d) => d.id === phone.device.id)?.info?.name,
      ).toBe('Phone'),
    );

    const stranger = await registered(alex);
    // One at a time: a call made before the last one is awaited can reject
    // with no handler yet.
    for (const call of [
      () => stranger.auth.updateDevice({ id: phone.device.id, name: 'Mine' }),
      () => stranger.auth.deleteDevice({ id: phone.device.id }),
    ]) {
      expect((await rejection(call())).code).toBe(Code.NotFound);
    }

    await desk.auth.deleteDevice({ id: phone.device.id });
    await vi.waitFor(() =>
      expect(myDevices(tab).map((d) => d.id)).toEqual([desk.device.id]),
    );
  });
});

describe("the account's clipboards", () => {
  test('another device of the account sees one with viewer NONE and the owner signature, and joins it as ACCOUNT with no code', async () => {
    const { registered, alex } = world();
    const owner = await registered();
    const ownerTab = await owner.tab();
    const { publicKey } = await generateClipboardKeyPair();
    const signature = randomBytes(64);
    const c = await owner.clipboards.createClipboard({
      streamId: ownerTab.streamId,
      ownerPublicKey: publicKey,
      ownerKeyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      ownerKeySignature: signature,
    });
    expect(c.onAccount).toBe(true);

    const mine = await registered();
    const tab = await mine.tab();
    await vi.waitFor(() =>
      expect(lastClipboard(tab, c.id)?.viewer).toBe(Clipboard_Viewer.NONE),
    );
    expect(lastClipboard(tab, c.id)?.ownerKeySignature).toEqual(signature);

    const joiner = await generateClipboardKeyPair();
    await mine.clipboards.requestJoin({
      clipboardId: c.id,
      streamId: tab.streamId,
      keyCommitment: await keyCommitment(c.id, joiner.publicKey),
      keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
    });
    await vi.waitFor(() =>
      expect(lastClipboard(ownerTab, c.id)?.members[0]?.via).toBe(
        Member_Via.ACCOUNT,
      ),
    );

    // Another account's device needs the code, and never sees it listed.
    const stranger = await registered(alex);
    const strangerTab = await stranger.tab();
    const err = await rejection(
      stranger.clipboards.requestJoin({
        clipboardId: c.id,
        streamId: strangerTab.streamId,
        keyCommitment: await keyCommitment(c.id, joiner.publicKey),
        keyAlgorithm: Clipboard_KeyAlgorithm.X25519,
      }),
    );
    expect(err.findDetails(ClipboardErrorSchema)[0]?.reason).toBe(
      ClipboardError_Reason.CLOSED,
    );
    expect(lastClipboard(strangerTab, c.id)).toBeUndefined();
  });
});
