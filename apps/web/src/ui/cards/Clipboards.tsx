import { formatCode } from '@clipboard/protocol';
import type { ClipboardState } from '../../client/types.js';
import { useEngineState } from '../EngineContext.js';
import { ClipboardCard } from './ClipboardCard.js';
import { OwnerCard } from './owner/OwnerCard.js';

/*
 * The clipboards band (the mockup's grey `.clips`): a folding card for every
 * clipboard this device is in, in the engine's order, which is newest first
 * by when each clipboard started. Nothing here sorts it again.
 */

function Card({ state }: { state: ClipboardState }) {
  if (state.role === 'owner') return <OwnerCard state={state} />;
  const code = state.clipboard.code;
  return (
    <ClipboardCard
      id={state.clipboard.id}
      folded
      heading={
        <div>
          <h2 className="sec">
            Clipboard{' '}
            {code !== '' && <span className="sid">{formatCode(code)}</span>}
          </h2>
        </div>
      }
    />
  );
}

export function Clipboards() {
  const clipboards = useEngineState((s) => s.clipboards);
  if (clipboards.length === 0) return null;
  return (
    <div className="clips">
      {clipboards.map((state) => (
        <Card key={state.clipboard.id} state={state} />
      ))}
    </div>
  );
}
