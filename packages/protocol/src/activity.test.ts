import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Clipboard_State,
  ClipboardSchema,
  type Item,
  ItemSchema,
  Item_State,
  type Member,
  MemberSchema,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import {
  type ActivityEntry,
  type ActivityKind,
  type ClipboardView,
  activityEntries,
} from './activity';

/** An arbitrary start, with a non-zero millisecond part so a lost fraction shows. */
const T = 1_800_000_000_123;
const SECOND = 1000;

/** What the viewer is when the log is for the owner tab. */
const OWNER = { role: 'owner' } as const;
/** The member tab of member `m-kiwi`. */
const KIWI = { role: 'member', memberId: 'm-kiwi' } as const;

/** A clipboard view with the given members and items. */
function view(
  members: Member[] = [],
  items: Item[] = [],
  clipboard: {
    code?: string;
    state?: Clipboard_State;
  } = {},
): ClipboardView {
  return {
    clipboard: create(ClipboardSchema, {
      id: 'c-1',
      code: clipboard.code ?? 'ABC234',
      state: clipboard.state ?? Clipboard_State.OPEN,
      createdAt: timestampFromMs(T),
      members,
    }),
    items,
  };
}

/** A member entry. Timestamps are given in milliseconds and left unset when not given. */
function member(
  id: string,
  status: Member_Status,
  via: Member_Via,
  at: { created?: number; joined?: number; ended?: number } = {},
): Member {
  return create(MemberSchema, {
    id,
    status,
    via,
    createdAt:
      at.created === undefined ? undefined : timestampFromMs(at.created),
    joinedAt: at.joined === undefined ? undefined : timestampFromMs(at.joined),
    endedAt: at.ended === undefined ? undefined : timestampFromMs(at.ended),
  });
}

/** An item. `memberId` unset means the owner added it. */
function item(
  id: string,
  state: Item_State,
  opts: {
    memberId?: string;
    ready?: number;
    ended?: number;
    readers?: { memberId: string; downloaded?: number }[];
  } = {},
): Item {
  return create(ItemSchema, {
    id,
    clipboardId: 'c-1',
    state,
    memberId: opts.memberId,
    readyAt: opts.ready === undefined ? undefined : timestampFromMs(opts.ready),
    endedAt: opts.ended === undefined ? undefined : timestampFromMs(opts.ended),
    readers: (opts.readers ?? []).map((r) => ({
      memberId: r.memberId,
      downloadedAt:
        r.downloaded === undefined ? undefined : timestampFromMs(r.downloaded),
    })),
  });
}

/** The `{ kind, ... }` of each entry without its time, to compare what happened and to whom. */
function whats(entries: ActivityEntry[]): Omit<ActivityEntry, 'atMs'>[] {
  return entries.map(({ atMs: _atMs, ...rest }) => rest);
}

describe('first sight and no change', () => {
  test('no previous view gives no entries, whatever is in the clipboard', () => {
    const next = view(
      [
        member('m-lychee', Member_Status.PENDING, Member_Via.CODE, {
          created: T,
        }),
      ],
      [item('i-1', Item_State.READY, { ready: T })],
    );
    expect(activityEntries(undefined, next, OWNER)).toEqual([]);
    expect(activityEntries(undefined, next, KIWI)).toEqual([]);
  });

  test('the same view twice gives no entries', () => {
    const next = view(
      [
        member('m-kiwi', Member_Status.JOINED, Member_Via.CODE, {
          created: T,
          joined: T + SECOND,
        }),
        member('m-lychee', Member_Status.REMOVED, Member_Via.CODE, {
          created: T,
          ended: T + 2 * SECOND,
        }),
      ],
      [
        item('i-1', Item_State.READY, {
          ready: T,
          readers: [{ memberId: 'm-kiwi', downloaded: T + SECOND }],
        }),
        item('i-2', Item_State.DELETED, { memberId: 'm-kiwi', ended: T }),
      ],
      { code: 'ABC234' },
    );
    const again = structuredClone(next);
    expect(activityEntries(next, again, OWNER)).toEqual([]);
    expect(activityEntries(next, next, OWNER)).toEqual([]);
    expect(activityEntries(next, next, KIWI)).toEqual([]);
  });

  test('a view that gains nothing visible gives no entries', () => {
    const prev = view([], []);
    const next = view([], [item('i-1', Item_State.UPLOADING)]);
    expect(activityEntries(prev, next, OWNER)).toEqual([]);
  });
});

describe('members', () => {
  test('a new PENDING member via CODE asked to join, at its creation time', () => {
    const lychee = member('m-lychee', Member_Status.PENDING, Member_Via.CODE, {
      created: T + 5 * SECOND,
    });
    expect(activityEntries(view(), view([lychee]), OWNER)).toEqual([
      { atMs: T + 5 * SECOND, kind: 'asked-to-join', memberId: 'm-lychee' },
    ]);
  });

  test('a new PENDING member via ACCOUNT asked to join too', () => {
    const sam = member('m-sam', Member_Status.PENDING, Member_Via.ACCOUNT, {
      created: T,
    });
    expect(whats(activityEntries(view(), view([sam]), OWNER))).toEqual([
      { kind: 'asked-to-join', memberId: 'm-sam' },
    ]);
  });

  test('an invite that is accepted logs nothing until the member has joined', () => {
    const invited = member('m-kiwi', Member_Status.INVITED, Member_Via.INVITE, {
      created: T,
    });
    const accepted = member(
      'm-kiwi',
      Member_Status.PENDING,
      Member_Via.INVITE,
      {
        created: T,
      },
    );
    expect(activityEntries(view(), view([invited]), OWNER)).toEqual([]);
    expect(activityEntries(view([invited]), view([accepted]), OWNER)).toEqual(
      [],
    );
    expect(activityEntries(view(), view([accepted]), OWNER)).toEqual([]);
  });

  test.each<[Member_Via, ActivityKind]>([
    [Member_Via.ACCOUNT, 'joined-on-its-own'],
    [Member_Via.CODE, 'joined'],
    [Member_Via.INVITE, 'accepted-invite'],
  ])('PENDING to JOINED via %s is %s, at its join time', (via, kind) => {
    const pending = member('m-kiwi', Member_Status.PENDING, via, {
      created: T,
    });
    const joined = member('m-kiwi', Member_Status.JOINED, via, {
      created: T,
      joined: T + 9 * SECOND,
    });
    expect(activityEntries(view([pending]), view([joined]), OWNER)).toEqual([
      { atMs: T + 9 * SECOND, kind, memberId: 'm-kiwi' },
    ]);
  });

  test('a member that is first seen already JOINED is logged as joined', () => {
    const joined = member('m-sam', Member_Status.JOINED, Member_Via.ACCOUNT, {
      created: T,
      joined: T + SECOND,
    });
    expect(activityEntries(view(), view([joined]), OWNER)).toEqual([
      { atMs: T + SECOND, kind: 'joined-on-its-own', memberId: 'm-sam' },
    ]);
  });

  test.each<[Member_Status, ActivityKind]>([
    [Member_Status.DECLINED, 'declined'],
    [Member_Status.REJECTED, 'rejected'],
    [Member_Status.CANCELLED, 'cancelled'],
  ])(
    'a waiting member that ends as %s is logged as %s, at its end time',
    (status, kind) => {
      const waiting = member(
        'm-lychee',
        Member_Status.PENDING,
        Member_Via.CODE,
        {
          created: T,
        },
      );
      const ended = member('m-lychee', status, Member_Via.CODE, {
        created: T,
        ended: T + 3 * SECOND,
      });
      expect(activityEntries(view([waiting]), view([ended]), OWNER)).toEqual([
        { atMs: T + 3 * SECOND, kind, memberId: 'm-lychee' },
      ]);
    },
  );

  test.each<[Member_Status, ActivityKind]>([
    [Member_Status.LEFT, 'left'],
    [Member_Status.REMOVED, 'removed'],
  ])(
    'a joined member that ends as %s is logged as %s, at its end time',
    (status, kind) => {
      const joined = member('m-kiwi', Member_Status.JOINED, Member_Via.CODE, {
        created: T,
        joined: T + SECOND,
      });
      const ended = member('m-kiwi', status, Member_Via.CODE, {
        created: T,
        joined: T + SECOND,
        ended: T + 4 * SECOND,
      });
      expect(activityEntries(view([joined]), view([ended]), OWNER)).toEqual([
        { atMs: T + 4 * SECOND, kind, memberId: 'm-kiwi' },
      ]);
    },
  );

  test('an invite the invited device declined is logged as declined', () => {
    const invited = member('m-kiwi', Member_Status.INVITED, Member_Via.INVITE, {
      created: T,
    });
    const declined = member(
      'm-kiwi',
      Member_Status.DECLINED,
      Member_Via.INVITE,
      {
        created: T,
        ended: T + SECOND,
      },
    );
    expect(
      whats(activityEntries(view([invited]), view([declined]), OWNER)),
    ).toEqual([{ kind: 'declined', memberId: 'm-kiwi' }]);
  });

  test('a member first seen already ended is logged as ended', () => {
    const rejected = member(
      'm-lychee',
      Member_Status.REJECTED,
      Member_Via.CODE,
      {
        created: T,
        ended: T + SECOND,
      },
    );
    expect(whats(activityEntries(view(), view([rejected]), OWNER))).toEqual([
      { kind: 'rejected', memberId: 'm-lychee' },
    ]);
  });

  test('a member that disappears from the view logs nothing', () => {
    const left = member('m-kiwi', Member_Status.LEFT, Member_Via.CODE, {
      created: T,
      ended: T + SECOND,
    });
    const waiting = member('m-lychee', Member_Status.PENDING, Member_Via.CODE, {
      created: T,
    });
    expect(activityEntries(view([left, waiting]), view(), OWNER)).toEqual([]);
  });

  test('a member that stays JOINED while another changes logs only the change', () => {
    const kiwi = member('m-kiwi', Member_Status.JOINED, Member_Via.CODE, {
      created: T,
      joined: T,
    });
    const plum = member('m-plum', Member_Status.PENDING, Member_Via.CODE, {
      created: T + SECOND,
    });
    expect(
      whats(activityEntries(view([kiwi]), view([kiwi, plum]), OWNER)),
    ).toEqual([{ kind: 'asked-to-join', memberId: 'm-plum' }]);
  });
});

describe('items', () => {
  test('a new READY item is sent, with its member, at its ready time', () => {
    const next = view(
      [],
      [
        item('i-1', Item_State.READY, {
          memberId: 'm-kiwi',
          ready: T + SECOND,
        }),
      ],
    );
    expect(activityEntries(view(), next, OWNER)).toEqual([
      { atMs: T + SECOND, kind: 'sent', memberId: 'm-kiwi', itemId: 'i-1' },
    ]);
  });

  test("an owner's item has no member id", () => {
    const next = view([], [item('i-1', Item_State.READY, { ready: T })]);
    const [entry] = activityEntries(view(), next, OWNER);
    expect(entry).toEqual({ atMs: T, kind: 'sent', itemId: 'i-1' });
    expect(entry).not.toHaveProperty('memberId');
  });

  test('an item that becomes READY after uploading is sent once, when it is ready', () => {
    const uploading = item('i-1', Item_State.UPLOADING, { memberId: 'm-kiwi' });
    const ready = item('i-1', Item_State.READY, {
      memberId: 'm-kiwi',
      ready: T + 7 * SECOND,
    });
    expect(
      activityEntries(view([], [uploading]), view([], [ready]), OWNER),
    ).toEqual([
      { atMs: T + 7 * SECOND, kind: 'sent', memberId: 'm-kiwi', itemId: 'i-1' },
    ]);
    expect(
      activityEntries(view([], [ready]), view([], [ready]), OWNER),
    ).toEqual([]);
  });

  test.each([Item_State.UPLOADING, Item_State.FAILED, Item_State.CANCELLED])(
    'an item first seen in state %s is not sent',
    (state) => {
      const next = view([], [item('i-1', state, { ended: T })]);
      expect(activityEntries(view(), next, OWNER)).toEqual([]);
    },
  );

  test('a reader that gains downloaded_at downloaded the item, at that time', () => {
    const before = item('i-1', Item_State.READY, {
      ready: T,
      readers: [{ memberId: 'm-kiwi' }, { memberId: 'm-plum' }],
    });
    const after = item('i-1', Item_State.READY, {
      ready: T,
      readers: [
        { memberId: 'm-kiwi', downloaded: T + 6 * SECOND },
        { memberId: 'm-plum' },
      ],
    });
    expect(
      activityEntries(view([], [before]), view([], [after]), OWNER),
    ).toEqual([
      {
        atMs: T + 6 * SECOND,
        kind: 'downloaded',
        memberId: 'm-kiwi',
        itemId: 'i-1',
      },
    ]);
  });

  test('a download under way is not logged', () => {
    const before = item('i-1', Item_State.READY, {
      ready: T,
      readers: [{ memberId: 'm-kiwi' }],
    });
    const after = item('i-1', Item_State.READY, {
      ready: T,
      readers: [{ memberId: 'm-kiwi' }],
    });
    after.readers[0]!.downloadingSince = timestampFromMs(T + SECOND);
    expect(
      activityEntries(view([], [before]), view([], [after]), OWNER),
    ).toEqual([]);
  });

  test("the owner's download of what a member sent is logged for that member, with no member ID", () => {
    const sent = (downloaded?: number) =>
      item('i-1', Item_State.READY, {
        memberId: 'm-kiwi',
        ready: T,
        readers: [{ memberId: '', downloaded }],
      });
    expect(
      activityEntries(view([], [sent()]), view([], [sent(T + SECOND)]), {
        role: 'member',
        memberId: 'm-kiwi',
      }),
    ).toEqual([{ atMs: T + SECOND, kind: 'downloaded', itemId: 'i-1' }]);
  });

  test('a reader that downloaded before is not logged again', () => {
    const readers = [{ memberId: 'm-kiwi', downloaded: T + SECOND }];
    const a = item('i-1', Item_State.READY, { ready: T, readers });
    const b = item('i-1', Item_State.READY, {
      ready: T,
      readers: [...readers, { memberId: 'm-plum', downloaded: T + 2 * SECOND }],
    });
    expect(whats(activityEntries(view([], [a]), view([], [b]), OWNER))).toEqual(
      [{ kind: 'downloaded', memberId: 'm-plum', itemId: 'i-1' }],
    );
  });

  test('a reader that is new and has already downloaded is logged', () => {
    const before = item('i-1', Item_State.READY, { ready: T });
    const after = item('i-1', Item_State.READY, {
      ready: T,
      readers: [{ memberId: 'm-kiwi', downloaded: T + SECOND }],
    });
    expect(
      whats(activityEntries(view([], [before]), view([], [after]), OWNER)),
    ).toEqual([{ kind: 'downloaded', memberId: 'm-kiwi', itemId: 'i-1' }]);
  });

  test('an item that is first seen ready and already downloaded is sent and downloaded', () => {
    const next = view(
      [],
      [
        item('i-1', Item_State.READY, {
          ready: T,
          readers: [{ memberId: 'm-kiwi', downloaded: T + SECOND }],
        }),
      ],
    );
    expect(activityEntries(view(), next, OWNER)).toEqual([
      { atMs: T, kind: 'sent', itemId: 'i-1' },
      {
        atMs: T + SECOND,
        kind: 'downloaded',
        memberId: 'm-kiwi',
        itemId: 'i-1',
      },
    ]);
  });

  test('an item that goes READY to DELETED is deleted, at its end time', () => {
    const ready = item('i-1', Item_State.READY, {
      memberId: 'm-kiwi',
      ready: T,
    });
    const deleted = item('i-1', Item_State.DELETED, {
      memberId: 'm-kiwi',
      ready: T,
      ended: T + 8 * SECOND,
    });
    expect(
      activityEntries(view([], [ready]), view([], [deleted]), OWNER),
    ).toEqual([
      {
        atMs: T + 8 * SECOND,
        kind: 'deleted',
        memberId: 'm-kiwi',
        itemId: 'i-1',
      },
    ]);
    expect(
      activityEntries(view([], [deleted]), view([], [deleted]), OWNER),
    ).toEqual([]);
  });

  test('an item that is sent and deleted between two views is both sent and deleted', () => {
    const deleted = item('i-1', Item_State.DELETED, {
      ready: T,
      ended: T + SECOND,
    });
    expect(activityEntries(view(), view([], [deleted]), OWNER)).toEqual([
      { atMs: T, kind: 'sent', itemId: 'i-1' },
      { atMs: T + SECOND, kind: 'deleted', itemId: 'i-1' },
    ]);
  });

  test('an item that disappears from the view logs nothing', () => {
    const ready = item('i-1', Item_State.READY, {
      ready: T,
      readers: [{ memberId: 'm-kiwi', downloaded: T }],
    });
    const uploading = item('i-2', Item_State.UPLOADING);
    expect(
      activityEntries(view([], [ready, uploading]), view(), OWNER),
    ).toEqual([]);
  });
});

describe('the clipboard itself', () => {
  test('a new code is logged, at the time passed in', () => {
    const prev = view([], [], { code: 'ABC234' });
    const next = view([], [], { code: 'XYZ789' });
    expect(activityEntries(prev, next, OWNER, T + 42)).toEqual([
      { atMs: T + 42, kind: 'new-code' },
    ]);
  });

  test('a new code is logged at the current time when none is passed in', () => {
    const prev = view([], [], { code: 'ABC234' });
    const next = view([], [], { code: 'XYZ789' });
    const before = Date.now();
    const [entry] = activityEntries(prev, next, OWNER);
    const after = Date.now();
    expect(entry?.kind).toBe('new-code');
    expect(entry?.atMs).toBeGreaterThanOrEqual(before);
    expect(entry?.atMs).toBeLessThanOrEqual(after);
  });

  test('a clipboard that turns CLOSED is logged as closed, at the time passed in', () => {
    const prev = view();
    const next = view([], [], { state: Clipboard_State.CLOSED });
    expect(activityEntries(prev, next, OWNER, T + 99)).toEqual([
      { atMs: T + 99, kind: 'closed' },
    ]);
  });

  test('a clipboard that stays CLOSED is not logged again', () => {
    const closed = view([], [], { state: Clipboard_State.CLOSED });
    expect(activityEntries(closed, closed, OWNER, T)).toEqual([]);
  });

  test('a new code on an open clipboard is in the owner log only', () => {
    const prev = view([], [], { code: 'ABC234' });
    const next = view([], [], { code: 'XYZ789' });
    expect(whats(activityEntries(prev, next, OWNER, T))).toEqual([
      { kind: 'new-code' },
    ]);
    expect(activityEntries(prev, next, KIWI, T)).toEqual([]);
  });

  test('a clipboard that closes with a different code is logged as closed only', () => {
    const prev = view([], [], { code: 'ABC234' });
    const next = view([], [], {
      code: 'XYZ789',
      state: Clipboard_State.CLOSED,
    });
    expect(whats(activityEntries(prev, next, OWNER, T))).toEqual([
      { kind: 'closed' },
    ]);
    expect(whats(activityEntries(prev, next, KIWI, T))).toEqual([
      { kind: 'closed' },
    ]);
  });

  test('a closed stub with no code is logged as closed, not as a new code', () => {
    // What the API sends once a clipboard is gone: the ID, CLOSED and nothing else.
    const prev = view([], [], { code: 'ABC234' });
    const stub = view([], [], { code: '', state: Clipboard_State.CLOSED });
    expect(whats(activityEntries(prev, stub, OWNER, T))).toEqual([
      { kind: 'closed' },
    ]);
    expect(whats(activityEntries(prev, stub, KIWI, T))).toEqual([
      { kind: 'closed' },
    ]);
  });

  test('an open clipboard whose code goes missing is not logged as a new code', () => {
    const prev = view([], [], { code: 'ABC234' });
    const next = view([], [], { code: '' });
    expect(activityEntries(prev, next, OWNER, T)).toEqual([]);
  });

  test('a member sees nothing when only the code changes', () => {
    const prev = view([], [], { code: 'ABC234' });
    const next = view([], [], { code: 'XYZ789' });
    expect(activityEntries(prev, next, KIWI, T)).toEqual([]);
  });
});

describe('what each viewer sees', () => {
  const lychee = member('m-lychee', Member_Status.PENDING, Member_Via.CODE, {
    created: T + 1 * SECOND,
  });
  const kiwiPending = member('m-kiwi', Member_Status.PENDING, Member_Via.CODE, {
    created: T,
  });
  const kiwiJoined = member('m-kiwi', Member_Status.JOINED, Member_Via.CODE, {
    created: T,
    joined: T + 2 * SECOND,
  });

  test('the owner sees every member and every item', () => {
    const prev = view([kiwiPending], []);
    const next = view(
      [kiwiJoined, lychee],
      [
        item('i-owner', Item_State.READY, { ready: T + 3 * SECOND }),
        item('i-kiwi', Item_State.READY, {
          memberId: 'm-kiwi',
          ready: T + 4 * SECOND,
        }),
        item('i-lychee', Item_State.READY, {
          memberId: 'm-lychee',
          ready: T + 5 * SECOND,
        }),
      ],
    );
    // Lychee asked at T + 1 s, before Kiwi joined at T + 2 s.
    expect(whats(activityEntries(prev, next, OWNER))).toEqual([
      { kind: 'asked-to-join', memberId: 'm-lychee' },
      { kind: 'joined', memberId: 'm-kiwi' },
      { kind: 'sent', itemId: 'i-owner' },
      { kind: 'sent', memberId: 'm-kiwi', itemId: 'i-kiwi' },
      { kind: 'sent', memberId: 'm-lychee', itemId: 'i-lychee' },
    ]);
  });

  test("a member sees its own entry, the owner's items and its own items, and nothing about other members", () => {
    const prev = view([kiwiPending], []);
    const next = view(
      [kiwiJoined, lychee],
      [
        item('i-owner', Item_State.READY, { ready: T + 3 * SECOND }),
        item('i-kiwi', Item_State.READY, {
          memberId: 'm-kiwi',
          ready: T + 4 * SECOND,
        }),
        item('i-lychee', Item_State.READY, {
          memberId: 'm-lychee',
          ready: T + 5 * SECOND,
        }),
      ],
    );
    expect(whats(activityEntries(prev, next, KIWI))).toEqual([
      { kind: 'joined', memberId: 'm-kiwi' },
      { kind: 'sent', itemId: 'i-owner' },
      { kind: 'sent', memberId: 'm-kiwi', itemId: 'i-kiwi' },
    ]);
  });

  test("a member sees nothing when only another member's entry and items change", () => {
    const kiwiItem = item('i-kiwi', Item_State.READY, {
      memberId: 'm-kiwi',
      ready: T,
    });
    const prev = view([kiwiJoined], [kiwiItem]);
    const next = view(
      [
        kiwiJoined,
        member('m-lychee', Member_Status.REMOVED, Member_Via.CODE, {
          created: T,
          ended: T + SECOND,
        }),
      ],
      [
        kiwiItem,
        item('i-lychee', Item_State.READY, { memberId: 'm-lychee', ready: T }),
        item('i-lychee-2', Item_State.DELETED, {
          memberId: 'm-lychee',
          ready: T,
          ended: T + SECOND,
        }),
      ],
    );
    expect(activityEntries(prev, next, KIWI)).toEqual([]);
  });

  test('a member sees when it downloaded, not when another member downloaded', () => {
    const readers = (downloaded: boolean) => [
      { memberId: 'm-kiwi', downloaded: downloaded ? T + SECOND : undefined },
      {
        memberId: 'm-lychee',
        downloaded: downloaded ? T + 2 * SECOND : undefined,
      },
    ];
    const before = item('i-owner', Item_State.READY, {
      ready: T,
      readers: readers(false),
    });
    const after = item('i-owner', Item_State.READY, {
      ready: T,
      readers: readers(true),
    });
    expect(
      whats(activityEntries(view([], [before]), view([], [after]), KIWI)),
    ).toEqual([{ kind: 'downloaded', memberId: 'm-kiwi', itemId: 'i-owner' }]);
    expect(
      whats(activityEntries(view([], [before]), view([], [after]), OWNER)),
    ).toEqual([
      { kind: 'downloaded', memberId: 'm-kiwi', itemId: 'i-owner' },
      { kind: 'downloaded', memberId: 'm-lychee', itemId: 'i-owner' },
    ]);
  });

  test("a member doesn't see another member's download of that member's own item", () => {
    const before = item('i-lychee', Item_State.READY, {
      memberId: 'm-lychee',
      ready: T,
      readers: [{ memberId: 'm-kiwi' }],
    });
    const after = item('i-lychee', Item_State.READY, {
      memberId: 'm-lychee',
      ready: T,
      readers: [{ memberId: 'm-kiwi', downloaded: T + SECOND }],
    });
    expect(
      activityEntries(view([], [before]), view([], [after]), KIWI),
    ).toEqual([]);
  });

  test('a member sees its own item being deleted', () => {
    const ready = item('i-kiwi', Item_State.READY, {
      memberId: 'm-kiwi',
      ready: T,
    });
    const deleted = item('i-kiwi', Item_State.DELETED, {
      memberId: 'm-kiwi',
      ready: T,
      ended: T + SECOND,
    });
    expect(
      whats(activityEntries(view([], [ready]), view([], [deleted]), KIWI)),
    ).toEqual([{ kind: 'deleted', memberId: 'm-kiwi', itemId: 'i-kiwi' }]);
  });

  test('a member sees its own earlier ending only when it is the member in the view', () => {
    const rejected = member('m-kiwi', Member_Status.REJECTED, Member_Via.CODE, {
      created: T,
      ended: T + SECOND,
    });
    expect(
      whats(activityEntries(view([kiwiPending]), view([rejected]), KIWI)),
    ).toEqual([{ kind: 'rejected', memberId: 'm-kiwi' }]);
  });
});

describe('order and missing times', () => {
  test('entries are ordered by time, earliest first, whatever order they were found in', () => {
    const prev = view(
      [
        member('m-kiwi', Member_Status.PENDING, Member_Via.CODE, {
          created: T,
        }),
      ],
      [item('i-1', Item_State.UPLOADING)],
    );
    const next = view(
      [
        member('m-kiwi', Member_Status.JOINED, Member_Via.CODE, {
          created: T,
          joined: T + 30 * SECOND,
        }),
        member('m-lychee', Member_Status.PENDING, Member_Via.CODE, {
          created: T + 10 * SECOND,
        }),
      ],
      [
        item('i-1', Item_State.READY, { ready: T + 20 * SECOND }),
        item('i-2', Item_State.READY, {
          memberId: 'm-kiwi',
          ready: T + 5 * SECOND,
        }),
      ],
      { code: 'XYZ789' },
    );
    const entries = activityEntries(prev, next, OWNER, T + 15 * SECOND);
    expect(entries.map((e) => e.atMs)).toEqual([
      T + 5 * SECOND,
      T + 10 * SECOND,
      T + 15 * SECOND,
      T + 20 * SECOND,
      T + 30 * SECOND,
    ]);
    expect(entries.map((e) => e.kind)).toEqual([
      'sent',
      'asked-to-join',
      'new-code',
      'sent',
      'joined',
    ]);
  });

  test('entries at the same time keep the order of members, then items, then the clipboard', () => {
    const prev = view([], [], { code: 'ABC234' });
    const next = view(
      [
        member('m-b', Member_Status.PENDING, Member_Via.CODE, { created: T }),
        member('m-a', Member_Status.PENDING, Member_Via.CODE, { created: T }),
      ],
      [
        item('i-2', Item_State.READY, { ready: T }),
        item('i-1', Item_State.READY, { ready: T }),
      ],
      { code: 'XYZ789' },
    );
    expect(whats(activityEntries(prev, next, OWNER, T))).toEqual([
      { kind: 'asked-to-join', memberId: 'm-b' },
      { kind: 'asked-to-join', memberId: 'm-a' },
      { kind: 'sent', itemId: 'i-2' },
      { kind: 'sent', itemId: 'i-1' },
      { kind: 'new-code' },
    ]);
  });

  test('a snapshot that is missing the time of an event uses the time passed in', () => {
    const next = view(
      [member('m-lychee', Member_Status.PENDING, Member_Via.CODE)],
      [item('i-1', Item_State.READY)],
    );
    expect(activityEntries(view(), next, OWNER, T + 77)).toEqual([
      { atMs: T + 77, kind: 'asked-to-join', memberId: 'm-lychee' },
      { atMs: T + 77, kind: 'sent', itemId: 'i-1' },
    ]);
  });

  test('the views passed in are not changed', () => {
    const prev = view([], [item('i-1', Item_State.UPLOADING)]);
    const next = view(
      [
        member('m-lychee', Member_Status.PENDING, Member_Via.CODE, {
          created: T,
        }),
      ],
      [item('i-1', Item_State.READY, { ready: T })],
    );
    const prevCopy = structuredClone(prev);
    const nextCopy = structuredClone(next);
    activityEntries(prev, next, OWNER, T);
    expect(prev).toEqual(prevCopy);
    expect(next).toEqual(nextCopy);
  });
});
