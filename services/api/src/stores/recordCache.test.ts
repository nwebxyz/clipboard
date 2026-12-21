import {
  describeRecordCache,
  deviceSample,
  userSample,
} from '../testing/recordCacheContract';
import { memoryDeviceCache, memoryUserCache } from './recordCache';

const done = async () => {};

describeRecordCache('users in memory', userSample, async () => ({
  cache: memoryUserCache(),
  close: done,
}));

describeRecordCache('devices in memory', deviceSample, async () => ({
  cache: memoryDeviceCache(),
  close: done,
}));
