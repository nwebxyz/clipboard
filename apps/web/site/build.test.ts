// @vitest-environment jsdom
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { readConfig } from '../src/config';
import { createStillEngine } from '../src/prerender';
import { App } from '../src/ui/App';
import { EngineProvider } from '../src/ui/EngineContext';

/*
 * Real builds, as a deployment runs them (`vite build`, in a process of its
 * own, with no DOM), and what they put in dist. Prerendering is on for
 * clipboard.now only, so these tests are where it runs before a release: the
 * HTML it writes must say what React then draws in its place.
 */

const SITE = 'https://clip.example.test';

/** Every VITE_* value, so nothing comes from a .env file. */
const BASE = {
  VITE_API_URL: 'https://api.example.test',
  VITE_GITHUB_URL: 'https://github.com/example/clipboard',
  VITE_CONTACT_EMAIL: 'hello@example.test',
  VITE_AUTH_PROVIDER: 'none',
  VITE_LOGIN_PROVIDERS: '',
  VITE_FIREBASE_API_KEY: '',
  VITE_FIREBASE_AUTH_DOMAIN: '',
  VITE_FIREBASE_PROJECT_ID: '',
  VITE_FIREBASE_APP_ID: '',
  VITE_SITE_URL: '',
  VITE_PRERENDER: '',
};

/** As clipboard.now is built: login by email, an address, prerendered. */
const HOSTED = {
  ...BASE,
  VITE_AUTH_PROVIDER: 'firebase',
  VITE_LOGIN_PROVIDERS: 'email',
  VITE_FIREBASE_API_KEY: 'key',
  VITE_FIREBASE_AUTH_DOMAIN: 'auth.example.test',
  VITE_FIREBASE_PROJECT_ID: 'project',
  VITE_FIREBASE_APP_ID: 'app',
  VITE_SITE_URL: SITE,
  VITE_PRERENDER: 'true',
};

const web = join(import.meta.dirname, '..');
const vite = join(
  dirname(createRequire(import.meta.url).resolve('vite/package.json')),
  'bin/vite.js',
);
const folders: string[] = [];

/** Builds with `env`, and reads what it wrote: undefined for no such file. */
async function build(env: Record<string, string>) {
  const dist = mkdtempSync(join(tmpdir(), 'clipboard-web-'));
  folders.push(dist);
  const { NODE_ENV: _, ...inherited } = process.env;
  await promisify(execFile)(
    process.execPath,
    [vite, 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'],
    { cwd: web, env: { ...inherited, ...env } },
  );
  return (file: string) =>
    existsSync(join(dist, file))
      ? readFileSync(join(dist, file), 'utf8')
      : undefined;
}

type Built = Awaited<ReturnType<typeof build>>;

/** A built page, parsed. */
function pageOf(built: Built, file: string): Document {
  const html = built(file);
  if (html === undefined) {
    throw new Error(`the build has no ${file}`);
  }
  return new DOMParser().parseFromString(html, 'text/html');
}

const metaOf = (doc: Document, name: string) =>
  doc
    .querySelector(`meta[name="${name}"], meta[property="${name}"]`)
    ?.getAttribute('content');
const canonicalOf = (doc: Document) =>
  doc.querySelector('link[rel="canonical"]')?.getAttribute('href');
const rootOf = (doc: Document) => {
  const root = doc.getElementById('root');
  if (root === null) {
    throw new Error('no #root');
  }
  return root;
};

afterAll(() => {
  for (const folder of folders) {
    rmSync(folder, { recursive: true, force: true });
  }
});

describe('a build with neither an address nor prerendering', () => {
  let built: Built;
  beforeAll(async () => {
    built = await build(BASE);
  }, 60_000);

  test('leaves the page to React', () => {
    for (const file of ['index.html', 'contact.html']) {
      expect(rootOf(pageOf(built, file)).innerHTML).toBe('');
    }
  });

  test('names no address', () => {
    expect(canonicalOf(pageOf(built, 'index.html'))).toBeUndefined();
    expect(built('robots.txt')).not.toContain('Sitemap');
    expect(built('sitemap.xml')).toBeUndefined();
    expect(built('llms.txt')).toBeUndefined();
  });

  test('has the 404 page, and no page for the email login it lacks', () => {
    expect(built('404.html')).toBeDefined();
    expect(built('login/email.html')).toBeUndefined();
  });
});

test('a build with no contact email has no Contact page', async () => {
  const built = await build({ ...BASE, VITE_CONTACT_EMAIL: '' });
  expect(built('contact.html')).toBeUndefined();
}, 60_000);

describe('the hosted build', () => {
  let built: Built;
  beforeAll(async () => {
    built = await build(HOSTED);
  }, 60_000);

  test('each page has its own title, description and address', () => {
    const home = pageOf(built, 'index.html');
    expect(home.title).toBe(
      'Online clipboard: send anything to any device · clipboard.now',
    );
    expect(metaOf(home, 'description')).toMatch(/phone.*computer/);
    expect(canonicalOf(home)).toBe(`${SITE}/`);
    expect(metaOf(home, 'og:title')).toBe(home.title);

    const contact = pageOf(built, 'contact.html');
    expect(contact.title).toBe('Contact · clipboard.now');
    expect(metaOf(contact, 'description')).toBe(
      'Get in touch with the clipboard.now team.',
    );
    expect(canonicalOf(contact)).toBe(`${SITE}/contact`);
  });

  test('every page of the app starts it', () => {
    const start = pageOf(built, 'index.html')
      .querySelector('script[type="module"]')
      ?.getAttribute('src');
    expect(start).toMatch(/^\/assets\//);
    for (const file of ['contact.html', 'login/email.html']) {
      expect(
        pageOf(built, file)
          .querySelector('script[type="module"]')
          ?.getAttribute('src'),
      ).toBe(start);
    }
  });

  test("the email link's page waits for React, out of search", () => {
    const page = pageOf(built, 'login/email.html');
    expect(rootOf(page).innerHTML).toBe('');
    expect(metaOf(page, 'robots')).toBe('noindex');
    expect(canonicalOf(page)).toBeUndefined();
  });

  test('the 404 page says so and links home, with no script and out of search', () => {
    const page = pageOf(built, '404.html');
    expect(page.querySelector('h1')?.textContent).toBe('Page not found');
    expect(page.querySelector('main a')?.getAttribute('href')).toBe('/');
    expect(page.querySelector('script')).toBeNull();
    expect(page.querySelector('link[rel="stylesheet"]')).not.toBeNull();
    expect(metaOf(page, 'robots')).toBe('noindex');
  });

  test('every icon and image a page names is in the build', () => {
    const page = pageOf(built, 'index.html');
    const named = [
      ...[...page.querySelectorAll('link[rel*="icon"], link[rel="manifest"]')]
        .map((link) => link.getAttribute('href') ?? '')
        .filter((href) => href !== ''),
      ...(
        JSON.parse(built('site.webmanifest') ?? '{}') as {
          icons: { src: string }[];
        }
      ).icons.map((icon) => icon.src),
      (metaOf(page, 'og:image') ?? '').replace(SITE, ''),
    ];
    expect(named).toHaveLength(8);
    expect(named.filter((path) => built(path) === undefined)).toEqual([]);
  });

  // The browser would fade its elements in from no style at all. The rule is
  // inside #root, so it goes when React draws the page.
  test('its HTML has no transitions of its own', () => {
    for (const file of ['index.html', 'contact.html']) {
      const first = rootOf(pageOf(built, file)).firstElementChild;
      expect(first?.tagName).toBe('STYLE');
      expect(first?.textContent).toBe('*{transition:none!important}');
    }
  });

  describe('its HTML is what React draws', () => {
    afterEach(() => {
      cleanup();
      window.history.replaceState(null, '', '/');
    });

    /** Each element's tag and class, without the styles MUI adds for SSR. */
    const shapeOf = (root: Element) =>
      [...root.querySelectorAll('*')]
        .filter((el) => el.tagName !== 'STYLE')
        .map((el) => `${el.tagName} ${el.getAttribute('class') ?? ''}`);
    const textOf = (root: Element) => {
      const copy = root.cloneNode(true) as Element;
      copy.querySelectorAll('style').forEach((style) => style.remove());
      return copy.textContent;
    };

    test.each([
      ['/', 'index.html', 'Online clipboard: send anything to any device'],
      ['/contact', 'contact.html', 'Get in touch'],
    ])('%s', async (path, file, heading) => {
      const root = rootOf(pageOf(built, file));
      expect(root.querySelectorAll('h1')).toHaveLength(1);
      expect(root.querySelector('h1')?.textContent).toBe(heading);

      window.history.replaceState(null, '', path);
      const config = readConfig(HOSTED, 'build');
      const { container } = await act(async () =>
        render(
          createElement(
            EngineProvider,
            {
              engine: createStillEngine(config),
              githubUrl: config.githubUrl,
              contactEmail: config.contactEmail,
            },
            createElement(App),
          ),
        ),
      );
      // The home page React keeps, hidden, behind Contact: the HTML has none.
      if (path === '/contact') {
        container.querySelector('#home')?.remove();
      }
      // The one thing only the browser knows: its paste shortcut.
      const drawn = textOf(container)?.replace(' Or press Ctrl+V.', '');
      expect(textOf(root)).toBe(drawn);
      expect(shapeOf(root)).toEqual(shapeOf(container));
    });
  });
});
