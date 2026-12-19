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
import type { ClipboardsView } from '../clipboardsView';
import type { StreamReady } from '../ready';
import type { ClipboardState, JoinProgress } from '../types';
import type { Attempt, Attempts } from './attempts';
import { ENDINGS, joinErrorOf } from './outcomes';
import type { JoinRecord } from './records';

/*
 * The invited tab's side (docs/joining.md, "Inviting a device on this
 * network" and "What each tab checks itself"):
 *
 * - An invite (this device's INVITED entry, in a MEMBER view) is an offer
 *   until the tab commits to it, with the owner key it came with.
 * - The tab commits to every invite by itself, however many wait, but only
 *   while the page is visible.
 * - A start that failed (the commitment lost or refused) doesn't start again
 *   by itself: the card shows why, and Decline still works. One that didn't
 *   get through (`failed`, no refusal the card names) starts again on its
 *   user's Accept, while the entry is still INVITED: a fresh key pair and
 *   commitment, with the owner key the invite came with, as the first start.
 *   If that stops before sending anything, nothing is left to start it by
 *   itself. One whose entry went PENDING anyway keeps Decline only.
 * - It accepts (AcceptJoin) only on its user's click, once the check code
 *   shows. A refusal the card can show (full, owner inactive, the tab's
 *   clipboard limit) goes on the card, the code still shown, and Accept may
 *   be pressed again. One refused because the clipboard closed ends the
 *   join: the card shows it closed.
 */

type ClipboardClient = Client<typeof PublicClipboardService>;

const KEY_BYTES = 32;

export interface InvitesDeps {
  client: ClipboardClient;
  ready: StreamReady;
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
  /**
   * Its user's Accept started it again: it goes if it stops before sending
   * anything, so nothing starts it by itself later.
   */
  again?: boolean;
}

/** This device's open invite in a snapshot, if it has one. */
function openInvite(c: Clipboard): Member | undefined {
  if (c.state !== Clipboard_State.OPEN) {
    return undefined;
  }
  if (c.viewer !== Clipboard_Viewer.MEMBER) {
    return undefined;
  }
  return c.members.find(
    (m) => m.status === Member_Status.INVITED && m.via === Member_Via.INVITE,
  );
}

export function createInvites(deps: InvitesDeps) {
  const { client, ready, view, attempts, visible } = deps;
  const offers = new Map<string, Offer>();
  /**
   * Invites the tab committed to, by entry, with the owner key each came
   * with: none is offered again; only its user's Accept starts one again.
   */
  const started = new Map<string, Uint8Array>();
  /**
   * Each attempt's AcceptJoin: a second click joins the first, and once one
   * went through nothing undoes it. A failed one may be clicked again.
   */
  const accepts = new WeakMap<Attempt, Promise<void>>();
  /** Invites its user declined: a dismissed card comes back for another only. */
  const declined = new Set<string>();

  function maybeStart(id: string) {
    const offer = offers.get(id);
    if (!offer || offer.starting || !visible()) {
      return;
    }
    start(id, offer).catch(() => undefined);
  }

  /** The page is visible again: waiting invites start. */
  function reconsider() {
    for (const id of [...offers.keys()]) {
      maybeStart(id);
      view.refresh(id);
    }
  }

  /**
   * A start stopped before sending anything: a first one waits for its next
   * chance; one its user's Accept started again is over, and its card shows
   * the failed start again.
   */
  function stop(id: string, offer: Offer) {
    offer.starting = false;
    if (offer.again && offers.get(id) === offer) {
      offers.delete(id);
    }
    view.refresh(id);
  }

  async function start(id: string, offer: Offer) {
    offer.starting = true;
    view.refresh(id);
    let made: Awaited<ReturnType<typeof generateClipboardKeyPair>>;
    let commitment: Uint8Array;
    try {
      // A fresh key pair, made after the owner key arrived.
      made = await generateClipboardKeyPair();
      commitment = await keyCommitment(id, made.publicKey);
    } catch (err) {
      stop(id, offer);
      throw err;
    }
    // Declined, ended or gone meanwhile: nothing starts.
    if (offers.get(id) !== offer) {
      return;
    }
    // Hidden meanwhile: it sends nothing while hidden. The key pair, never
    // sent, goes; a first start begins again once visible.
    if (!visible()) {
      stop(id, offer);
      return;
    }
    offers.delete(id);
    started.set(offer.memberId, offer.ownerPublicKey);
    const record: JoinRecord = {
      clipboardId: id,
      keyPair: made,
      ownerPublicKey: offer.ownerPublicKey,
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
    view.refresh(id);
    // Not sent, or cancelled by leaving: the card shows `failed`, and it
    // stays so.
    await attempts.commit(id, attempt);
  }

  /**
   * Its user's Accept on an invite whose start didn't get through: the
   * start begins again, while the snapshot still shows the entry INVITED.
   * A second click joins the first. One that stops before sending anything
   * leaves nothing behind that starts by itself.
   */
  function startAgain(id: string, attempt: Attempt): Promise<void> {
    const running = accepts.get(attempt);
    if (running) {
      return running;
    }
    const c = view.find(id)?.clipboard;
    const invite = c && openInvite(c);
    const ownerPublicKey = invite && started.get(invite.id);
    const failed =
      attempt.view.phase === 'ended' && attempt.view.error === 'failed';
    if (
      !failed ||
      invite === undefined ||
      invite.id !== attempt.memberId ||
      ownerPublicKey === undefined
    ) {
      return Promise.reject(new Error('No invite to accept here.'));
    }
    const offer: Offer = {
      memberId: invite.id,
      ownerPublicKey,
      starting: false,
      again: true,
    };
    offers.set(id, offer);
    const call = start(id, offer).finally(() => accepts.delete(attempt));
    accepts.set(attempt, call);
    return call;
  }

  function onSnapshot(s: ClipboardState) {
    const id = s.clipboard.id;
    // A running attempt is attempts.ts's to move on.
    if (attempts.get(id)?.record) {
      return;
    }
    const invite = openInvite(s.clipboard);
    const offer = offers.get(id);
    if (invite === undefined) {
      if (offer === undefined) {
        return;
      }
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
    // One the tab committed to already: its start failed, and stays so.
    if (started.has(invite.id)) {
      return;
    }
    if (offer?.memberId !== invite.id) {
      if (s.clipboard.ownerPublicKey.length !== KEY_BYTES) {
        return;
      }
      offers.set(id, {
        memberId: invite.id,
        ownerPublicKey: new Uint8Array(s.clipboard.ownerPublicKey),
        starting: false,
      });
    }
    maybeStart(id);
    view.refresh(id);
  }

  return {
    onSnapshot,

    /** What an invite's card shows before its attempt runs. */
    viewOf(id: string): JoinProgress | undefined {
      return offers.has(id) ? { phase: 'committing' } : undefined;
    },

    forget: (id: string) => void offers.delete(id),

    /** A snapshot of a clipboard the tab left: a new invite brings it back. */
    reopens(c: Clipboard): boolean {
      const invite = openInvite(c);
      return invite !== undefined && !declined.has(invite.id);
    },

    onVisible(isVisible: boolean) {
      if (isVisible) {
        reconsider();
      }
    },

    async acceptInvite(id: string): Promise<void> {
      const attempt = attempts.get(id);
      if (attempt?.kind !== 'invite') {
        throw new Error('No invite to accept here.');
      }
      // Its start didn't get through: Accept starts it again, if it may.
      if (attempt.record === undefined) {
        return startAgain(id, attempt);
      }
      const running = accepts.get(attempt);
      if (running) {
        return running;
      }
      const c = view.find(id)?.clipboard;
      const m = c && attempts.ownEntry(c, attempt);
      if (m === undefined || attempt.view.phase !== 'revealed') {
        throw new Error("The check code isn't ready yet.");
      }
      attempt.accepting = true;
      if (attempt.view.error !== undefined) {
        const next: JoinProgress = { ...attempt.view };
        delete next.error;
        attempts.setView(id, attempt, next);
      }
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
          const error = joinErrorOf(err);
          if (error === 'closed') {
            // Over: its keys go, and the card shows it closed at once.
            if (attempt.view.phase !== 'revealed') {
              return;
            }
            attempts.end(id, attempt);
            attempts.setView(id, attempt, {
              ...attempt.view,
              phase: 'ended',
              error,
            });
            return;
          }
          const shown =
            error === 'full' ||
            error === 'owner-inactive' ||
            error === 'clipboard-limit';
          if (!shown) {
            throw err;
          }
          // Ended meanwhile: the card shows that instead.
          if (attempt.view.phase !== 'revealed') {
            return;
          }
          attempts.setView(id, attempt, { ...attempt.view, error });
        }
      })();
      accepts.set(attempt, call);
      return call;
    },

    async declineInvite(id: string): Promise<void> {
      const attempt = attempts.get(id);
      const invite = attempt?.kind === 'invite' ? attempt : undefined;
      const offer = offers.get(id);
      // The running attempt, else a waiting invite, else one whose start
      // failed, which may still be open.
      const memberId = invite?.record
        ? invite.memberId
        : (offer?.memberId ?? invite?.memberId);
      if (memberId === undefined) {
        throw new Error('No invite to decline here.');
      }
      offers.delete(id);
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
      view.dismiss(id);
    },
  };
}

export type Invites = ReturnType<typeof createInvites>;
