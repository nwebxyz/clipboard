// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  DOWNLOAD_IN_MEMORY_MAX,
  MiB,
  UPLOADED_CHECK_SHOWN,
} from '@clipboard/config';
import {
  Event_LimitsSchema,
  Item_Kind,
  Item_State,
  Tier,
} from '@clipboard/proto-gen';
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ItemState } from '../../client/types';
import {
  itemState,
  type ItemStateOverrides,
  memberView,
  OWNER_CLIPBOARD_ID,
  ownerClipboard,
} from '../testing/fixtures';
import {
  cardOf,
  renderCards,
  rowOf,
  setSystemClipboard,
} from '../testing/renderCards';
import { rateLimited } from '../testing/renderStart';

const BUSY = 'Too busy right now. Try again in a moment.';
const TOO_BIG =
  'This file is too big to download in this browser. Try desktop Chrome or Edge.';

/** A time today, in this machine's time zone, as epoch milliseconds. */
const at = (h: number, m: number) => new Date(2026, 11, 13, h, m).getTime();
const mb = (n: number) => BigInt(Math.round(n * MiB));

/** The system clipboard's writeText, standing in for the browser's. */
function stubWriteText() {
  const writeText = vi.fn(async () => {});
  setSystemClipboard({ writeText });
  return writeText;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(window, 'showSaveFilePicker');
  Reflect.deleteProperty(URL, 'createObjectURL');
  Reflect.deleteProperty(URL, 'revokeObjectURL');
});

/** This tab's own item, on its way: holiday-photos.zip at 64%. */
const uploading = (o: ItemStateOverrides = {}) =>
  itemState({
    mine: true,
    readable: false,
    item: { id: 'item-photos', state: Item_State.UPLOADING, size: mb(148) },
    header: { fileName: 'holiday-photos.zip', contentSize: mb(148) },
    upload: { sent: 64, total: 100 },
    ...o,
  });

const uploaded = () =>
  itemState({
    mine: true,
    readable: false,
    item: { id: 'item-photos', state: Item_State.READY, size: mb(148) },
    header: { fileName: 'holiday-photos.zip', contentSize: mb(148) },
  });

/** The row of the item whose name is `name`. */
function itemRow(name: string | RegExp): HTMLElement {
  const row = screen.getByText(name, { selector: '.name' }).closest('li');
  if (row === null) {
    throw new Error('no item row');
  }
  return row;
}

/** The owner card with these items of its own. */
const own = (items: ItemState[], state = {}) =>
  renderCards([ownerClipboard({ items })], state);

describe('own items', () => {
  test('uploading: its size and progress, "You", and Cancel', async () => {
    const { engine, user } = own([uploading()]);
    const row = itemRow('holiday-photos.zip');
    expect(row).toHaveClass('item');
    expect(row.querySelector('.info')).toHaveTextContent(
      '148 MB · uploading 64%',
    );
    expect(row.querySelector('.bar i')).toHaveStyle({ width: '64%' });
    expect(within(row).getByText('You')).toHaveClass('from', 'me');
    await user.click(within(row).getByRole('button', { name: 'Cancel' }));
    expect(engine.cancelItem).toHaveBeenCalledWith('item-photos');
  });

  test('once uploaded: a check icon for a moment, then Delete', async () => {
    vi.useFakeTimers({ now: at(10, 0) });
    const { engine } = renderCards(
      [ownerClipboard({ items: [uploading()] })],
      {},
      { fakeTimers: true },
    );
    act(() =>
      engine.set({ clipboards: [ownerClipboard({ items: [uploaded()] })] }),
    );
    const row = itemRow('holiday-photos.zip');
    expect(within(row).getByRole('img', { name: 'Uploaded' })).toBeVisible();
    expect(within(row).queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(within(row).queryByTitle('Delete')).toBeNull();
    expect(row.querySelector('.info')).toHaveTextContent('148 MB · uploaded');

    act(() => vi.advanceTimersByTime(UPLOADED_CHECK_SHOWN));
    expect(within(row).queryByRole('img', { name: 'Uploaded' })).toBeNull();
    const del = within(row).getByRole('button', { name: 'Delete' });
    expect(del).toHaveClass('del');
    await act(async () => fireEvent.click(del));
    expect(engine.deleteItem).toHaveBeenCalledWith('item-photos');
  });

  test('uploaded before the card showed it: Delete at once', () => {
    own([uploaded()]);
    expect(
      within(itemRow('holiday-photos.zip')).getByRole('button', {
        name: 'Delete',
      }),
    ).toBeEnabled();
  });

  test('a secret: never previewed', () => {
    own([
      itemState({
        mine: true,
        readable: false,
        item: { kind: Item_Kind.SECRET },
        header: { fileName: undefined, mimeType: 'text/plain' },
      }),
    ]);
    expect(itemRow('Secret').querySelector('.info')).toHaveTextContent(
      'Hidden · never previewed',
    );
  });

  test('a text: its preview, cut, and its length', () => {
    own([
      itemState({
        mine: true,
        readable: false,
        item: { kind: Item_Kind.TEXT },
        header: {
          fileName: undefined,
          textPreview: "Here's the wifi password for",
          textLength: 84,
        },
      }),
    ]);
    const row = itemRow(`"Here's the wifi password for…"`);
    expect(row.querySelector('.info')).toHaveTextContent(
      'Text · 84 characters',
    );
  });

  test('an image shows its decrypted preview as the thumbnail', () => {
    own([
      itemState({
        mine: true,
        readable: false,
        item: { kind: Item_Kind.IMAGE },
        header: {
          fileName: 'IMG_2038.HEIC',
          mimeType: 'image/heic',
          imagePreview: new Uint8Array([1, 2, 3]),
        },
      }),
    ]);
    const img = itemRow('IMG_2038.HEIC').querySelector('.ki img');
    expect(img).toHaveAttribute('src', 'data:image/jpeg;base64,AQID');
    expect(img).toHaveAttribute('alt', '');
  });

  test('an image without a preview has the image icon', () => {
    own([
      itemState({
        mine: true,
        item: { kind: Item_Kind.IMAGE },
        header: { fileName: 'IMG_2038.HEIC', mimeType: 'image/heic' },
      }),
    ]);
    const ki = itemRow('IMG_2038.HEIC').querySelector('.ki')!;
    expect(ki.querySelector('img')).toBeNull();
    expect(ki.querySelector('svg.ico')).not.toBeNull();
  });

  test.each([
    ['changed', 'This file changed while it was sending. Send it again.'],
    ['busy', BUSY],
    ['item-limit', "You've added as many items as this clipboard allows."],
    ['network', "Couldn't send this. Send it again."],
  ] as const)(
    'a failed upload (%s) says why, with no action',
    (failed, text) => {
      own([
        uploading({
          // Ended, as the engine leaves it, with why on the upload.
          item: {
            id: 'item-photos',
            state: Item_State.CANCELLED,
            size: mb(148),
          },
          upload: { sent: 10, total: 100, failed },
        }),
      ]);
      const row = itemRow('holiday-photos.zip');
      expect(row).toHaveTextContent(text);
      expect(within(row).queryByRole('button')).toBeNull();
    },
  );

  const LOGIN = { loginAvailable: true };
  test.each([
    ['a login would send it', 60, 100, LOGIN, '10 MB need an account'],
    ['too large with a login too', 148, 100, LOGIN, "100 MB can't be sent."],
    ['a login allows no more', 60, undefined, LOGIN, "10 MB can't be sent."],
    ['this page has no login', 60, 100, {}, "10 MB can't be sent."],
    [
      'logged in',
      60,
      undefined,
      { ...LOGIN, user: { id: 'user-sam', name: 'Sam', tier: Tier.FREE } },
      "10 MB can't be sent.",
    ],
  ])(
    'too large (%s): the limit, from the stream’s Limits',
    (_, size, loginMax, state, words) => {
      const tooLarge = uploading({
        item: { id: 'item-photos', state: Item_State.FAILED, size: mb(size) },
        upload: { sent: 0, total: 100, failed: 'too-large' },
      });
      const limits = create(Event_LimitsSchema, {
        maxItemSize: mb(10),
        ...(loginMax === undefined ? {} : { loginMaxItemSize: mb(loginMax) }),
      });
      own([tooLarge], { limits, ...state });
      expect(itemRow('holiday-photos.zip')).toHaveTextContent(
        `Files over ${words}`,
      );
    },
  );

  test('rate limited, Delete says busy and stays usable', async () => {
    const { engine, user } = own([uploaded()]);
    engine.deleteItem.mockRejectedValueOnce(rateLimited());
    const row = itemRow('holiday-photos.zip');
    const del = within(row).getByRole('button', { name: 'Delete' });
    await user.click(del);
    expect(await within(row).findByText(BUSY)).toBeInTheDocument();
    expect(del).toBeEnabled();
  });

  test('ended items are gone from the list', () => {
    own([
      itemState({ mine: true, item: { state: Item_State.CANCELLED } }),
      itemState({ mine: true, item: { id: 'x', state: Item_State.DELETED } }),
    ]);
    expect(document.querySelector('.items li')).toBeNull();
  });
});

describe('what a member sent', () => {
  /** The owner card with Kiwi joined, and these items from Kiwi. */
  const fromKiwi = (items: ItemState[]) =>
    renderCards([ownerClipboard({ members: [memberView()], items })]);

  const kiwis = (o: Parameters<typeof itemState>[0] = {}) =>
    itemState({
      ...o,
      item: {
        id: 'item-notes',
        memberId: 'member-kiwi',
        readyAt: timestampFromMs(at(10, 44)),
        ...o.item,
      },
      header:
        o.header === null
          ? null
          : {
              fileName: 'meeting-notes.txt',
              mimeType: 'text/plain',
              contentSize: 12n * 1024n,
              ...o.header,
            },
    });

  test('a file: its size and time, Download and Delete', async () => {
    const createObjectURL = vi.fn(() => 'blob:notes');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        expect(this.download).toBe('meeting-notes.txt');
        expect(this.href).toBe('blob:notes');
      });
    const { engine, user } = fromKiwi([kiwis()]);
    const blob = new Blob(['notes']);
    engine.download.mockResolvedValueOnce(blob);
    const row = itemRow('meeting-notes.txt');
    expect(row.closest('.ritems')).not.toBeNull();
    expect(row.querySelector('.info')).toHaveTextContent('12 KB · 10:44');
    await user.click(within(row).getByRole('button', { name: 'Download' }));
    expect(engine.download).toHaveBeenCalledWith('item-notes', {
      kind: 'memory',
    });
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    await user.click(within(row).getByRole('button', { name: 'Delete' }));
    expect(engine.deleteItem).toHaveBeenCalledWith('item-notes');
  });

  test('rate limited, Download says busy and stays usable', async () => {
    const { engine, user } = fromKiwi([kiwis()]);
    engine.download.mockRejectedValueOnce(rateLimited());
    const row = itemRow('meeting-notes.txt');
    const download = within(row).getByRole('button', { name: 'Download' });
    await user.click(download);
    expect(await within(row).findByText(BUSY)).toBeInTheDocument();
    expect(download).toBeEnabled();
  });

  test('too big for memory, without a save picker: says so and doesn’t start', async () => {
    const { engine, user } = fromKiwi([
      kiwis({ header: { contentSize: BigInt(DOWNLOAD_IN_MEMORY_MAX) + 1n } }),
    ]);
    const row = itemRow('meeting-notes.txt');
    await user.click(within(row).getByRole('button', { name: 'Download' }));
    expect(await within(row).findByText(TOO_BIG)).toBeInTheDocument();
    expect(engine.download).not.toHaveBeenCalled();
  });

  test('too big for memory, with a save picker: it opens on the click, then the download writes to the file', async () => {
    const createWritable = vi.fn(async () => new WritableStream<Uint8Array>());
    const showSaveFilePicker = vi.fn(async () => ({ createWritable }));
    Object.assign(window, { showSaveFilePicker });
    const { engine, user } = fromKiwi([
      kiwis({ header: { contentSize: BigInt(DOWNLOAD_IN_MEMORY_MAX) + 1n } }),
    ]);
    await user.click(
      within(itemRow('meeting-notes.txt')).getByRole('button', {
        name: 'Download',
      }),
    );
    expect(showSaveFilePicker).toHaveBeenCalledWith({
      suggestedName: 'meeting-notes.txt',
    });
    await waitFor(() => expect(engine.download).toHaveBeenCalledTimes(1));
    const sink = engine.download.mock.calls[0]![1];
    expect(sink.kind).toBe('writable');
  });

  test('a text: Copy downloads it and puts it on the system clipboard', async () => {
    const { engine, user } = fromKiwi([
      kiwis({
        item: { kind: Item_Kind.TEXT },
        header: {
          fileName: undefined,
          textPreview: "Here's the wifi password for",
          textLength: 84,
        },
      }),
    ]);
    engine.download.mockResolvedValueOnce(new Blob(['the whole text']));
    const writeText = stubWriteText();
    const row = itemRow(`"Here's the wifi password for…"`);
    expect(row.querySelector('.info')).toHaveTextContent(
      'Text · 84 characters · 10:44',
    );
    await user.click(within(row).getByRole('button', { name: 'Copy' }));
    expect(engine.download).toHaveBeenCalledWith('item-notes', {
      kind: 'memory',
    });
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('the whole text'),
    );
  });

  test('a secret: Reveal shows it, Copy copies it without showing it', async () => {
    const { engine, user } = fromKiwi([
      kiwis({
        item: { kind: Item_Kind.SECRET },
        header: { fileName: undefined },
      }),
    ]);
    engine.revealSecret.mockResolvedValue('hunter2');
    const writeText = stubWriteText();
    const row = itemRow('Secret');
    expect(row.querySelector('.info')).toHaveTextContent(
      'Hidden · copy it without showing it',
    );
    await user.click(within(row).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('hunter2'));
    expect(row).not.toHaveTextContent('hunter2');
    await user.click(within(row).getByRole('button', { name: 'Reveal' }));
    expect(engine.revealSecret).toHaveBeenCalledWith('item-notes');
    expect(await within(row).findByText('hunter2')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Hide' }));
    expect(row).not.toHaveTextContent('hunter2');
  });

  test.each([
    ['its member row', () => rowOf('Kiwi')],
    ['the card', () => cardOf(OWNER_CLIPBOARD_ID)],
  ])('a revealed secret hides again when %s folds', async (_, fold) => {
    const { engine, user } = fromKiwi([
      kiwis({
        item: { kind: Item_Kind.SECRET },
        header: { fileName: undefined },
      }),
    ]);
    engine.revealSecret.mockResolvedValue('hunter2');
    const row = itemRow('Secret');
    await user.click(within(row).getByRole('button', { name: 'Reveal' }));
    expect(await within(row).findByText('hunter2')).toBeInTheDocument();
    const details = fold() as HTMLDetailsElement;
    await user.click(
      details.querySelector(':scope > summary .dn, :scope > summary h2')!,
    );
    await waitFor(() => expect(details).not.toHaveAttribute('open'));
    await waitFor(() => expect(document.body).not.toHaveTextContent('hunter2'));
    await user.click(
      details.querySelector(':scope > summary .dn, :scope > summary h2')!,
    );
    await waitFor(() => expect(details).toHaveAttribute('open'));
    expect(document.body).not.toHaveTextContent('hunter2');
    expect(within(row).getByRole('button', { name: 'Reveal' })).toBeEnabled();
  });

  test('not readable yet: Download waits', () => {
    fromKiwi([kiwis({ readable: false })]);
    expect(
      within(itemRow('meeting-notes.txt')).getByRole('button', {
        name: 'Download',
      }),
    ).toBeDisabled();
  });

  test('still uploading: its progress, and nothing to press', () => {
    fromKiwi([
      kiwis({
        readable: false,
        item: { state: Item_State.UPLOADING },
        header: { fileName: 'IMG_2041.HEIC', contentSize: mb(3.4) },
        upload: { sent: 40, total: 100 },
      }),
    ]);
    const row = itemRow('IMG_2041.HEIC');
    expect(row.querySelector('.info')).toHaveTextContent(
      '3.4 MB · uploading 40%',
    );
    expect(within(row).queryByRole('button')).toBeNull();
    expect(rowOf('Kiwi')).toHaveTextContent('Sending 1');
  });

  test('a download on its way shows how far it got', () => {
    fromKiwi([kiwis({ download: { received: 25, total: 100 } })]);
    expect(
      itemRow('meeting-notes.txt').querySelector('.info'),
    ).toHaveTextContent('12 KB · downloading 25%');
  });
});
