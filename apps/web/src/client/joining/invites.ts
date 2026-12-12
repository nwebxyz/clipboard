import { type Client, Code, ConnectError } from '@connectrpc/connect';
import { generateClipboardKeyPair, keyCommitment } from '@clipboard/crypto';
import {
  type Clipboard,
  Clipboard_State,
  Clipboard_Viewer,
  type Member,
  Member_Status,
  Member_Via,
  type PublicClipboardService,
} from '@clipboard/proto-gen';
import { joinerMayAutoStart } from '@clipboard/protocol';
import type { ClipboardsView } from '../clipboardsView.js';
import type { StreamReady } from '../ready.js';
import type { ClipboardState, JoinView } from '../types.js';
import type { Attempt, Attempts } from './attempts.js';
import { ENDINGS } from './outcomes.js';
import type { JoinRecord, Records } from './records.js';

/*
 * The invited tab's side (docs/joining.md, "Inviting a device on this
 * network" and "What each tab checks itself"):
 *
 * - An invite (this device's INVITED entry, in a MEMBER view) is an offer
 *   until the tab commits to it, with the owner key it came with.
 * - The tab commits by itself only while the page is visible and
 *   `joinerMayAutoStart` allows, over every attempt it took part in across
 *   all clipboards, and the starts on their way (records.ts reserves their
 *   places, own-device joins' included). Past that the card shows
 *   `needs-click`, and Show check code starts it. A start by click is its
 *   user's, like a code join, so it doesn't count.
 * - It accepts (AcceptJoin) only on its user's click, once the check code
 *   shows. Accepting or declining decides the attempt: it stops counting, and
 *   a waiting invite may then start by itself. One the API ends keeps
 *   counting.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

const KEY_BYTES = 32;

export interface InvitesDeps {
  client: ClipboardClient;
  ready: StreamReady;
  records: Records;
  view: ClipboardsView;
  attempts: Attempts;
  /** Whether the page is visible: only then does an invite start by itself. */
  visible(): boolean;
}

/** An invite the tab hasn't committed to. */
interface Offer {
  memberId: string;
  /** The owner key the invite came with: the attempt keeps it. */
  ownerPublicKey: Uint8Array;
  /** Its key pair is being made. */
  starting: boolean;
  /** Started by its user's click. */
  clicked: boolean;
}

/** This device's open invite in a snapshot, if it has one. */
function openInvite(c: Clipboard): Member | undefined {
  if (c.state !== Clipboard_State.OPEN) return undefined;
  if (c.viewer !== Clipboard_Viewer.MEMBER) return undefined;
  return c.members.find(
    (m) => m.status === Member_Status.INVITED && m.via === Member_Via.INVITE,
  );
}

export function createInvites(deps: InvitesDeps) {
  const { client, ready, records, view, attempts, visible } = deps;
  const offers = new Map<string, Offer>();
  /**
   * Each attempt's AcceptJoin: a second click joins the first, and once one
   * went through nothing undoes it. A failed one may be clicked again.
   */
  const accepts = new WeakMap<Attempt, Promise<void>>();
  /** Invites its user declined: a dismissed card comes back for another only. */
  const declined = new Set<string>();
  // A decision anywhere (an own-device trust included) may free the limit.
  records.onDecided(() => reconsider());

  /** The limit, counting the starts on their way that no click began. */
  const mayAutoStart = () => joinerMayAutoStart(records.joinAttempts());

  function maybeStart(id: string) {
    const offer = offers.get(id);
    if (!offer || offer.starting || !visible() || !mayAutoStart()) return;
    start(id, offer, false).catch(() => undefined);
  }

  /** The limit or the page changed: waiting invites may start, and show it. */
  function reconsider() {
    for (const id of [...offers.keys()]) {
      maybeStart(id);
      view.refresh(id);
    }
  }

  async function start(id: string, offer: Offer, clicked: boolean) {
    offer.starting = true;
    offer.clicked = clicked;
    // A start no click began holds its place while its key pair is made.
    const release = clicked ? () => {} : records.reserve();
    view.refresh(id);
    let made: Awaited<ReturnType<typeof generateClipboardKeyPair>>;
    let commitment: Uint8Array;
    try {
      // A fresh key pair, made after the owner key arrived.
      made = await generateClipboardKeyPair();
      commitment = await keyCommitment(id, made.publicKey);
    } catch (err) {
      offer.starting = false;
      release();
      throw err;
    }
    // Declined, ended or gone meanwhile: nothing starts.
    if (offers.get(id) !== offer) return release();
    // Hidden meanwhile: a start no click began sends nothing while hidden.
    // The key pair, never sent, goes; the start begins again once visible.
    if (!clicked && !visible()) {
      offer.starting = false;
      release();
      view.refresh(id);
      return;
    }
    offers.delete(id);
    const record: JoinRecord = {
      clipboardId: id,
      keyPair: made,
      ownerPublicKey: offer.ownerPublicKey,
      decidedByUser: clicked,
      checkedBySignature: false,
    };
    const attempt: Attempt = {
      kind: 'invite',
      memberId: offer.memberId,
      commitment,
      view: { phase: 'committing' },
      reveal: 'idle',
      accepting: false,
    };
    attempts.begin(id, attempt, record);
    release();
    view.refresh(id);
    try {
      await attempts.commit(id, attempt);
    } catch (err) {
      // Not sent, or cancelled by leaving: the invite may still be open.
      const s = view.find(id);
      if (s) onSnapshot(s);
      throw err;
    }
  }

  function onSnapshot(s: ClipboardState) {
    const id = s.clipboard.id;
    // A running attempt is attempts.ts's to move on.
    if (attempts.get(id)?.record) return;
    const invite = openInvite(s.clipboard);
    const offer = offers.get(id);
    if (invite === undefined) {
      if (offer === undefined) return;
      offers.delete(id);
      // It ended before the tab started: the card says how.
      const entry = s.clipboard.members.find((m) => m.id === offer.memberId);
      const error = entry && ENDINGS[entry.status];
      if (error && s.clipboard.viewer === Clipboard_Viewer.MEMBER) {
        attempts.set(id, {
          kind: 'invite',
          memberId: offer.memberId,
          commitment: new Uint8Array(),
          view: { phase: 'ended', error },
          reveal: 'idle',
          accepting: false,
        });
      }
      view.refresh(id);
      reconsider();
      return;
    }
    if (offer?.memberId !== invite.id) {
      if (s.clipboard.ownerPublicKey.length !== KEY_BYTES) return;
      offers.set(id, {
        memberId: invite.id,
        ownerPublicKey: new Uint8Array(s.clipboard.ownerPublicKey),
        starting: false,
        clicked: false,
      });
    }
    maybeStart(id);
    view.refresh(id);
  }

  return {
    onSnapshot,

    /** What an invite's card shows before its attempt runs. */
    viewOf(id: string): JoinView | undefined {
      const offer = offers.get(id);
      if (offer === undefined) return undefined;
      const auto = offer.starting || mayAutoStart();
      return { phase: auto ? 'committing' : 'needs-click' };
    },

    forget: (id: string) => void offers.delete(id),

    /** A snapshot of a clipboard the tab left: a new invite brings it back. */
    reopens(c: Clipboard): boolean {
      const invite = openInvite(c);
      return invite !== undefined && !declined.has(invite.id);
    },

    onVisible(isVisible: boolean) {
      if (isVisible) reconsider();
    },

    async showCheckCode(id: string): Promise<void> {
      const offer = offers.get(id);
      if (offer === undefined) {
        throw new Error('No join here waits for a click.');
      }
      if (offer.starting) return;
      await start(id, offer, true);
    },

    async acceptInvite(id: string): Promise<void> {
      const attempt = attempts.get(id);
      const record = attempt?.record;
      if (attempt?.kind !== 'invite' || record === undefined) {
        throw new Error('No invite to accept here.');
      }
      const running = accepts.get(attempt);
      if (running) return running;
      const c = view.find(id)?.clipboard;
      const m = c && attempts.ownEntry(c, attempt);
      if (m === undefined || attempt.view.phase !== 'revealed') {
        throw new Error("The check code isn't ready yet.");
      }
      attempt.accepting = true;
      const call = (async () => {
        try {
          await client.acceptJoin({
            clipboardId: id,
            streamId: await ready.streamId(),
            memberId: m.id,
          });
        } catch (err) {
          accepts.delete(attempt);
          attempt.accepting = false;
          throw err;
        }
        records.decideJoin(record);
        reconsider();
      })();
      accepts.set(attempt, call);
      return call;
    },

    async declineInvite(id: string): Promise<void> {
      const attempt = attempts.get(id);
      const offer = offers.get(id);
      let memberId: string | undefined;
      if (attempt?.kind === 'invite' && attempt.record) {
        records.decideJoin(attempt.record);
        memberId = attempt.memberId;
      } else if (offer) {
        memberId = offer.memberId;
      } else {
        throw new Error('No invite to decline here.');
      }
      offers.delete(id);
      if (memberId !== undefined) {
        declined.add(memberId);
        try {
          await client.declineJoin({
            clipboardId: id,
            streamId: await ready.streamId(),
            memberId,
          });
        } catch (err) {
          // Ended already: nothing left to decline.
          if (ConnectError.from(err).code !== Code.FailedPrecondition) {
            throw err;
          }
        }
      }
      view.dismiss(id);
      reconsider();
    },
  };
}

export type Invites = ReturnType<typeof createInvites>;
