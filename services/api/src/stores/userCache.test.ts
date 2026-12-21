import { describeUserCache } from '../testing/userCacheContract';
import { memoryUserCache } from './userCache';

describeUserCache('memory', async () => ({
  cache: memoryUserCache(),
  close: async () => {},
}));
