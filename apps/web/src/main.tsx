import { createRoot } from 'react-dom/client';
import { readConfig } from './config';
import { readDeviceInput } from './platform/deviceInput';
import { createIndexedDbDeviceStore } from './platform/indexedDbStore';
import { startLanguage } from './startLanguage';
import { startPage } from './startPage';

/*
 * The page: its language (startLanguage.ts), its configuration from the `VITE_*` values built in (a path such
 * as `/` resolved on this page's origin), and the browser's parts: its query,
 * what it says about the device, and IndexedDB to keep the device in.
 */

/**
 * localStorage, reached on each call: reaching it can throw (storage
 * blocked), and its user catches what a call throws.
 */
const pageStorage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) =>
    window.localStorage.setItem(key, value),
  removeItem: (key: string) => window.localStorage.removeItem(key),
};

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Missing #root element');
}

const root = createRoot(rootElement);
const setup = async () => ({
  config: readConfig(
    import.meta.env,
    import.meta.env.DEV ? 'dev' : 'build',
    window.location.origin,
  ),
  page: {
    href: window.location.href,
    search: window.location.search,
    origin: window.location.origin,
    storage: pageStorage,
    device: await readDeviceInput(navigator),
    deviceStore: createIndexedDbDeviceStore,
  },
});

void startLanguage(window).then(() => startPage(root, setup));
