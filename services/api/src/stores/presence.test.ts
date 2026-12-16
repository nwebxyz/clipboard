import { describePresenceStore } from '../testing/presenceStoreContract';
import { memoryPresenceStore } from './presence';

describePresenceStore('memory', async (clock) => ({
  presence: memoryPresenceStore(clock),
  close: async () => {},
}));
