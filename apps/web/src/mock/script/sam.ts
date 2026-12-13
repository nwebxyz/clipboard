import { create } from '@bufbuild/protobuf';
import {
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
} from '@clipboard/proto-gen';
import type { TrustedDevice } from '@clipboard/protocol';
import type { Identity } from '../../client/identity.js';
import type { Engine } from '../../client/types.js';
import { SAM } from '../user.js';
import {
  after,
  type Cast,
  type FakeDevice,
  firstTime,
  newIdentity,
  registerOnAccount,
  SAM_IP,
  watch,
} from './fakes.js';
import { link, photo } from './samples.js';

/*
 * Sam's other devices (the spec's "The mock" table):
 *
 * - Sam's iPhone owns a clipboard with a photo and a link. When the page is
 *   Sam, the iPhone and the page trust each other from the start, so the page
 *   joins it on its own, and the iPhone joins every clipboard the page starts.
 * - Work MacBook owns a clipboard, then goes offline: its owner is inactive,
 *   and the page shows a waiting card. The mock leaves presence expiry out,
 *   so it stays that way until the clipboard closes on its idle TTL.
 * - Home PC is trusted by nobody. It comes online the first time the page
 *   starts a clipboard while logged in, and asks to join each of the
 *   account's clipboards as a new device. Once the page's user trusted and
 *   let it in, it trusts the page back.
 *
 * They are on another network than the page: logged in, the page lists them
 * under "My devices" whatever the network.
 */

const IPHONE: FakeDevice = {
  name: "Sam's iPhone",
  info: {
    type: DeviceInfo_Type.MOBILE,
    os: DeviceInfo_Os.IOS,
    client: DeviceInfo_Client.APP,
  },
  ip: SAM_IP,
  user: SAM,
};

const MACBOOK: FakeDevice = {
  name: 'Work MacBook',
  info: {
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.MACOS,
    client: DeviceInfo_Client.SAFARI,
  },
  ip: SAM_IP,
  user: SAM,
};

const HOME_PC: FakeDevice = {
  name: 'Home PC',
  info: {
    type: DeviceInfo_Type.DESKTOP,
    os: DeviceInfo_Os.WINDOWS,
    client: DeviceInfo_Client.EDGE,
  },
  ip: SAM_IP,
  user: SAM,
};

export interface SamsDevices {
  /**
   * Home PC comes online, if it isn't yet. It asks to join every clipboard of
   * the account by itself, the page's too.
   */
  homePcComesOnline(): void;
}

/** The page's device as another device's trusted list holds it. */
function trustedOf(identity: Identity): TrustedDevice {
  return {
    deviceId: identity.deviceId,
    signingPublicKey: new Uint8Array(identity.signing.publicKey),
    name: identity.name,
  };
}

/**
 * Starts Sam's iPhone and Work MacBook, before the page's engine starts, so
 * they are on the account when it first lists Sam's devices. `page` is the
 * page's stored device: when the page is Sam, it's on the account already,
 * it trusts the iPhone and the iPhone trusts it.
 */
export async function startSamsDevices(
  cast: Cast,
  page: { identity: Identity; isSam: boolean },
): Promise<SamsDevices> {
  if (page.isSam) {
    // As an earlier visit would have: devices that trust each other are on
    // the account, and a device drops a trusted one the account doesn't
    // list. Its engine registers it again, with its type, OS and client.
    await registerOnAccount(cast.server, SAM, {
      secret: page.identity.secret,
      signingPublicKey: page.identity.signing.publicKey,
      info: create(DeviceInfoSchema, { name: page.identity.name }),
    });
  }
  const phone = await newIdentity(
    IPHONE.name,
    page.isSam ? [trustedOf(page.identity)] : [],
  );
  if (page.isSam) await page.identity.trust(phone.trusted);
  const iphone = await cast.device({ ...IPHONE, store: phone.store });
  await iphone.startClipboard([photo(), link()]);

  const macbook = await cast.device(MACBOOK);
  await macbook.startClipboard([]);
  macbook.stop();

  let homePc: Promise<void> | undefined;
  return {
    homePcComesOnline() {
      homePc ??= cast.device(HOME_PC).then((pc) => trustsBack(cast, pc));
      homePc.catch(() => undefined);
    },
  };
}

/**
 * Home PC's user: once the page let Home PC into one of its clipboards, it
 * presses Trust <page>: both trust each other then.
 */
function trustsBack(cast: Cast, pc: Engine) {
  const trusted = new Set<string>();
  watch(pc, (s) => {
    for (const c of s.clipboards) {
      const id = c.clipboard.id;
      if (c.join?.phase === 'joined' && c.join.trustOwnerPrompt) {
        if (firstTime(trusted, id)) {
          after(cast.clock, 0, () => pc.trustOwner(id));
        }
      }
    }
  });
}
