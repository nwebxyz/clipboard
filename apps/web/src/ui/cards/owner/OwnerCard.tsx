import { Item_Kind, Member_Status } from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import type { ClipboardState, ItemState } from '../../../client/types';
import { deviceName } from '../../deviceInfo';
import { useEngineState } from '../../EngineContext';
import { plural } from '../../format';
import { useNarrow } from '../../narrow';
import { CreationDisabled } from '../../start/CreationDisabled';
import { ActivityLog } from '../ActivityLog';
import { AddItems } from '../AddItems';
import { ClipboardCard } from '../ClipboardCard';
import { Countdown, CountdownChip } from '../Countdown';
import { downloadsOf } from '../downloads';
import { isListed, ItemRow } from '../ItemRow';
import { useAction } from '../useAction';
import { CodeShare } from './CodeShare';
import { MemberRow } from './MemberRow';
import { needsAnswer } from './needsAnswer';
import { GoneRow } from './rowParts';

/*
 * The card of a clipboard this tab started (apps/web/CLAUDE.md, "Owner
 * card"). Left: Add more, its own items, the code with link and QR, the
 * countdown with Extend. Right: "In this clipboard" with the device count,
 * a row per member and per join, Activity, Close clipboard. On a phone, where
 * that comes far down, the rows that wait for an answer are the first thing on
 * the card instead. One started before login stays on this device only:
 * folded, "This device only".
 */

/** "2 of 10 devices": joined members, against max_devices when it's known. */
function deviceCount(s: ClipboardState): string {
  const n = s.members.filter(
    (v) => v.member.status === Member_Status.JOINED,
  ).length;
  const max = s.clipboard.maxDevices;
  if (max !== undefined) {
    return `${n} of ${max} devices`;
  }
  return n === 1 ? '1 device' : `${n} devices`;
}

/** Each member's listed items, by member ID. */
function itemsByMember(items: ItemState[]): Map<string, ItemState[]> {
  const by = new Map<string, ItemState[]>();
  for (const i of items) {
    const from = i.item.memberId;
    if (i.mine || from === undefined || !isListed(i)) {
      continue;
    }
    by.set(from, [...(by.get(from) ?? []), i]);
  }
  return by;
}

/** On a phone, first on the card: who waits for this device's user. */
function Asking({ state }: { state: ClipboardState }) {
  const asking = state.members.filter(needsAnswer);
  if (asking.length === 0) {
    return null;
  }
  return (
    <div className="mlist">
      {asking.map((view) => (
        <MemberRow
          key={view.member.id}
          clipboardId={state.clipboard.id}
          view={view}
          items={[]}
        />
      ))}
    </div>
  );
}

/** `askingAbove`: the rows that wait for an answer are at the card's top. */
function Members({
  state,
  askingAbove,
}: {
  state: ClipboardState;
  askingAbove: boolean;
}) {
  const id = state.clipboard.id;
  const sent = itemsByMember(state.items);
  const rows = state.members.map((view) => {
    // A member shown as joined has its items on its row: only once it's in
    // (let in, approved or trusted, and its key checked).
    const joined = view.member.status === Member_Status.JOINED;
    const items = joined ? (sent.get(view.member.id) ?? []) : [];
    if (joined) {
      sent.delete(view.member.id);
    }
    if (askingAbove && needsAnswer(view)) {
      return null;
    }
    return (
      <MemberRow
        key={view.member.id}
        clipboardId={id}
        view={view}
        items={items}
      />
    );
  });
  // Who the tab let in, isn't in any more, and sent something here: under
  // the name it had. A member that has gone from the list was let in when
  // it's in `departed`; one whose entry ended still shows only what this
  // tab could read, which it could only from a member it let in. Nothing
  // from a device it never let in, whatever the snapshot says.
  const gone = [...sent].flatMap(([memberId, items]) => {
    const departed = state.departed?.find((d) => d.memberId === memberId);
    const ended = state.members.find((v) => v.member.id === memberId);
    let row: { name: string; items: ItemState[] } | undefined;
    if (departed) {
      row = { name: departed.name, items };
    } else if (ended) {
      const name = deviceName(ended.member.info);
      row = { name, items: items.filter((i) => i.readable) };
    }
    if (row === undefined || row.items.length === 0) {
      return [];
    }
    return [<GoneRow key={memberId} name={row.name} items={row.items} />];
  });
  return (
    <div className="mlist">
      {rows}
      {gone}
    </div>
  );
}

/** "1 file", "2 items": what it holds, as the "This device only" line says it. */
function holds(items: ItemState[]): string {
  const files = items.every(
    (i) => i.item.kind === Item_Kind.FILE || i.item.kind === Item_Kind.IMAGE,
  );
  return plural(items.length, files ? 'file' : 'item');
}

export function OwnerCard({ state }: { state: ClipboardState }) {
  const createDisabled = useEngineState((s) => s.createDisabled);
  const extend = useAction();
  const close = useAction();
  const narrow = useNarrow();
  const c = state.clipboard;
  const own = state.items.filter((i) => i.mine && isListed(i));
  const local = state.localOnly;

  return (
    <ClipboardCard
      id={c.id}
      code={c.code}
      folded={local}
      takesItems={!createDisabled}
      heading={
        <div>
          <h2 className="sec">
            Clipboard <span className="sid">{formatCode(c.code)}</span>
          </h2>
          <p className="sub">
            {local
              ? [
                  'Started here before you logged in',
                  ...(own.length > 0 ? [holds(own)] : []),
                  "your other devices don't see it",
                ].join(' · ')
              : 'Started here · everyone you let in gets what you add'}
          </p>
        </div>
      }
      chip={
        local ? (
          <span className="chip grey">This device only</span>
        ) : (
          <CountdownChip clipboard={c} />
        )
      }
    >
      <div className="cbody">
        {narrow && <Asking state={state} />}
        <div>
          {createDisabled ? (
            <CreationDisabled compact />
          ) : (
            <AddItems clipboardId={c.id} title="Add more" icon="plus" />
          )}
          {own.length > 0 && (
            <ul className="items">
              {own.map((i) => (
                <ItemRow
                  key={i.item.id}
                  item={i}
                  downloads={downloadsOf(state, i)}
                />
              ))}
            </ul>
          )}
          <div className="divider" />
          <CodeShare id={c.id} code={c.code} />
          <Countdown
            clipboard={c}
            idleTtlMs={state.idleTtlMs}
            extending={extend.busy}
            note={
              narrow
                ? 'Stay on this page, or nobody else can join.'
                : 'Keep this tab open, or nobody else can join.'
            }
            onExtend={() =>
              extend.run(
                (engine) => engine.extend(c.id),
                "Couldn't extend this clipboard. Try again.",
              )
            }
          />
          {extend.error !== null && (
            <div className="note" role="alert" style={{ color: 'var(--warn)' }}>
              {extend.error}
            </div>
          )}
        </div>
        <div>
          <div className="sec-head">
            <div>
              <h3 className="sec" style={{ fontSize: 15 }}>
                In this clipboard
              </h3>
              <p className="sub">
                Each device sees only you and what you share. What they send
                comes only to you.
              </p>
            </div>
            <span className="chip">{deviceCount(state)}</span>
          </div>
          <Members state={state} askingAbove={narrow} />
          <ActivityLog state={state} />
          <div className="session-actions">
            {close.error !== null && (
              <span
                role="alert"
                className="sub"
                style={{ color: 'var(--warn)' }}
              >
                {close.error}
              </span>
            )}
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={close.busy}
              onClick={() =>
                close.run(
                  (engine) => engine.close(c.id),
                  "Couldn't close this clipboard. Try again.",
                )
              }
            >
              Close clipboard
            </button>
          </div>
        </div>
      </div>
    </ClipboardCard>
  );
}
