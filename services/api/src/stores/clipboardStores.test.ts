import { describeClipboardIndexStore } from '../testing/clipboardIndexStoreContract';
import {
  describeClipboardStore,
  GRACE,
} from '../testing/clipboardStoreContract';
import { describeCodeStore } from '../testing/codeStoreContract';
import { describeOpenInviteStore } from '../testing/openInviteStoreContract';
import { memoryClipboardIndexStore } from './clipboardIndexes';
import { memoryClipboardStore } from './clipboards';
import { memoryCodeStore } from './codes';
import { memoryOpenInviteStore } from './openInvites';

const done = async () => {};

describeClipboardStore('memory', async (clock) => ({
  store: memoryClipboardStore({ graceMs: GRACE, clock }),
  close: done,
}));

describeCodeStore('memory', async () => ({
  codes: memoryCodeStore(),
  close: done,
}));

describeClipboardIndexStore('memory', async (clock) => ({
  indexes: memoryClipboardIndexStore(clock),
  close: done,
}));

describeOpenInviteStore('memory', async () => ({
  invites: memoryOpenInviteStore(),
  close: done,
}));
