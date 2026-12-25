// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  Item_Kind,
  Item_State,
  Member_Status,
  MemberState,
} from '@clipboard/proto-gen';
import type { ActivityEntry } from '@clipboard/protocol';
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';
import {
  itemState,
  memberClipboard,
  memberView,
  ownerClipboard,
} from '../testing/fixtures';
import { renderCards } from '../testing/renderCards';
import { namesOf } from './downloads';

/* docs/items.md, "Downloading": who has downloaded what this tab sent. */

afterEach(cleanup);

const T = timestampFromMs(Date.now());
const done = (memberId: string) => ({ memberId, downloadedAt: T });
const running = (memberId: string) => ({ memberId, downloadingSince: T });

const device = (id: string, name: string, state = MemberState.ACTIVE) =>
  memberView({ member: { id, info: { name }, state } });
const KIWI = device('m-kiwi', 'Kiwi');
const PLUM = device('m-plum', 'Plum');
const FIG = device('m-fig', 'Fig');

type Readers = { memberId: string }[];
const report = (readers: Readers, state = Item_State.READY) =>
  itemState({ mine: true, item: { readers, state } });

/** The info line of the owner's quarterly-report.pdf. */
function ownerInfo(
  readers: Readers,
  o: Parameters<typeof ownerClipboard>[0] = {},
): HTMLElement {
  renderCards([
    ownerClipboard({
      members: [KIWI, PLUM, FIG],
      items: [report(readers)],
      ...o,
    }),
  ]);
  return screen
    .getByText('quarterly-report.pdf', { selector: '.name' })
    .closest('li')!
    .querySelector<HTMLElement>('.info')!;
}

describe("the owner's own item", () => {
  test('nobody yet: uploaded', () => {
    expect(ownerInfo([{ memberId: 'm-kiwi' }])).toHaveTextContent(
      '2 MB · uploaded',
    );
  });

  test('under way: who is downloading, and nothing says it is done', () => {
    const info = ownerInfo([running('m-kiwi')]);
    expect(info).toHaveTextContent('2 MB · Kiwi is downloading');
    expect(info).not.toHaveTextContent('Downloaded');
    expect(info).not.toHaveTextContent('uploaded');
  });

  test('done: "Downloaded by Kiwi", with a check icon', () => {
    const info = ownerInfo([done('m-kiwi')]);
    expect(info).toHaveTextContent('2 MB · Downloaded by Kiwi');
    expect(info.querySelector('.downloaded svg')).toBeInTheDocument();
  });

  test('several: those done, then those under way', () => {
    expect(
      ownerInfo([done('m-kiwi'), done('m-plum'), running('m-fig')]),
    ).toHaveTextContent('Downloaded by Kiwi and Plum · Fig is downloading');
  });

  test('several under way', () => {
    expect(ownerInfo([running('m-kiwi'), running('m-plum')])).toHaveTextContent(
      '2 MB · Kiwi and Plum are downloading',
    );
  });

  test('a device that went inactive or left is not downloading', () => {
    const info = ownerInfo([running('m-kiwi'), running('m-plum')], {
      members: [
        device('m-kiwi', 'Kiwi', MemberState.INACTIVE),
        memberView({
          member: {
            id: 'm-plum',
            info: { name: 'Plum' },
            status: Member_Status.LEFT,
          },
        }),
      ],
    });
    expect(info).toHaveTextContent('2 MB · uploaded');
    expect(info).not.toHaveTextContent('downloading');
  });

  test('a device that downloaded it and left is still named', () => {
    const log: ActivityEntry[] = [
      {
        atMs: Date.now(),
        kind: 'downloaded',
        memberId: 'm-gone',
        itemId: 'item-report',
      },
    ];
    expect(
      ownerInfo([{ memberId: 'm-kiwi' }], {
        log,
        departed: [{ memberId: 'm-gone', name: 'Lime' }],
      }),
    ).toHaveTextContent('Downloaded by Lime');
  });

  test('someone else’s item says nothing about downloads', () => {
    renderCards([
      ownerClipboard({
        members: [KIWI],
        items: [
          itemState({
            item: { memberId: 'm-kiwi', readers: [done('')] },
          }),
        ],
      }),
    ]);
    expect(screen.queryByText(/Downloaded by/)).toBeNull();
  });
});

describe('what a member sent', () => {
  const sent = (readers: Readers, ownerState = MemberState.ACTIVE) => {
    renderCards([
      memberClipboard({
        clipboard: { ownerState },
        items: [
          itemState({
            mine: true,
            item: {
              memberId: 'member-mango',
              kind: Item_Kind.SECRET,
              readers,
            },
            header: { fileName: undefined },
          }),
        ],
      }),
    ]);
    return document.querySelector('.item .from.me')!.closest('li')!;
  };

  test('the owner is downloading it, then has it', () => {
    expect(sent([running('')])).toHaveTextContent('Papaya is downloading');
    cleanup();
    expect(sent([done('')])).toHaveTextContent('Downloaded by Papaya');
  });

  test('not while the owner is away', () => {
    expect(sent([running('')], MemberState.INACTIVE)).not.toHaveTextContent(
      'downloading',
    );
  });
});

test('names', () => {
  expect(namesOf(['Kiwi'])).toBe('Kiwi');
  expect(namesOf(['Kiwi', 'Plum'])).toBe('Kiwi and Plum');
  expect(namesOf(['Kiwi', 'Plum', 'Fig'])).toBe('Kiwi and 2 more');
});
