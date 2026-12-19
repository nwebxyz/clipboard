import type { ComponentType } from 'react';
import type { ClipboardState } from '../../client/types';
import { useEngineState } from '../EngineContext';
import { type CardKind, cardKind } from './cardKind';
import { ClosedCard } from './ClosedCard';
import { InviteCard } from './InviteCard';
import { MemberCard } from './member/MemberCard';
import { OtherTabCard } from './OtherTabCard';
import { OwnDeviceCard } from './OwnDeviceCard';
import { OwnerCard } from './owner/OwnerCard';
import { WaitingCard } from './WaitingCard';

/*
 * The clipboards band (the mockup's grey `.clips`): a folding card for every
 * clipboard this device is in and, signed in, every open clipboard of the
 * account, in the engine's order, which is newest first by when each
 * clipboard started. Nothing here sorts it again. Each gets the card for how
 * this tab is in it (cardKind.ts).
 */

const CARDS = {
  owner: OwnerCard,
  member: MemberCard,
  invite: InviteCard,
  waiting: WaitingCard,
  'own-device': OwnDeviceCard,
  ended: ClosedCard,
  'other-tab': OtherTabCard,
} satisfies Record<CardKind, ComponentType<{ state: ClipboardState }>>;

function Card({ state }: { state: ClipboardState }) {
  const Kind = CARDS[cardKind(state)];
  return <Kind state={state} />;
}

export function Clipboards() {
  const clipboards = useEngineState((s) => s.clipboards);
  if (clipboards.length === 0) {
    return null;
  }
  return (
    <div className="clips">
      {clipboards.map((state) => (
        <Card key={state.clipboard.id} state={state} />
      ))}
    </div>
  );
}
