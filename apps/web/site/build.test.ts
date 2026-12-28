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
import { loadLanguage, t } from '../src/i18n';
import { addressOf, splitAddress } from '../src/i18n/address';
import { textsIn } from '../src/i18n/all';
import { htmlLangOf, LANGUAGES } from '../src/i18n/languages';
import { createStillEngine } from '../src/prerender';
import { App } from '../src/ui/App';
import { EngineProvider } from '../src/ui/EngineContext';
import { PAGES } from '../src/ui/pageMeta';
import { setTabLanguage } from '../src/ui/tabLanguage';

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
const alternatesOf = (doc: Document) =>
  [...doc.querySelectorAll('link[rel="alternate"][hreflang]')].map((link) => [
    link.getAttribute('hreflang'),
    link.getAttribute('href'),
  ]);
/** The app's script, and what a page's head runs before it. */
const scriptsOf = (doc: Document) => ({
  app: doc.querySelector('script[type="module"]')?.getAttribute('src'),
  inline: [...doc.querySelectorAll('script:not([type])')].map(
    (script) => script.textContent,
  ),
});
const fileAt = (path: string) => `${path.slice(1) || 'index'}.html`;
const translated = LANGUAGES.map((l) => l.code).filter((l) => l !== 'en');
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
    for (const file of ['index.html', 'contact.html', 'vi/contact.html']) {
      const page = pageOf(built, file);
      expect(rootOf(page).innerHTML).toBe('');
      // Nothing to hide from a visitor who gets another language.
      expect(scriptsOf(page).inline).toEqual([]);
    }
  });

  test('names no address', () => {
    expect(canonicalOf(pageOf(built, 'index.html'))).toBeUndefined();
    expect(alternatesOf(pageOf(built, 'vi.html'))).toEqual([]);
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
  expect(built('vi.html')).toBeDefined();
  expect(built('vi/contact.html')).toBeUndefined();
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

  describe.each(translated)('in %s', (language) => {
    const text = textsIn(language);

    test('each page is a file of its own, in that language', () => {
      const home = pageOf(built, `${language}.html`);
      expect(home.documentElement.lang).toBe(htmlLangOf(language));
      expect(home.title).toBe(text('meta.homeTitle'));
      expect(metaOf(home, 'description')).toBe(text('meta.homeDescription'));
      expect(canonicalOf(home)).toBe(`${SITE}/${language}`);

      const contact = pageOf(built, `${language}/contact.html`);
      expect(contact.documentElement.lang).toBe(htmlLangOf(language));
      expect(contact.title).toBe(text('meta.contactTitle'));
      expect(canonicalOf(contact)).toBe(`${SITE}/${language}/contact`);
    });

    test('its pages have its texts on the way with the app', () => {
      const page = pageOf(built, `${language}.html`);
      const preloaded = [
        ...page.querySelectorAll('link[rel="modulepreload"]'),
      ].map((link) => built(link.getAttribute('href') ?? '') ?? '');
      const words = JSON.stringify(text('hero.text')).slice(1, -1);
      expect(preloaded.some((script) => script.includes(words))).toBe(true);
    });

    test('its 404 page says so in it, and links to its home page', () => {
      const page = pageOf(built, `${language}/404.html`);
      expect(page.documentElement.lang).toBe(htmlLangOf(language));
      expect(page.querySelector('h1')?.textContent).toBe(
        text('notFound.title'),
      );
      for (const link of page.querySelectorAll('a')) {
        expect(link.getAttribute('href')).toBe(`/${language}`);
      }
      expect(page.querySelector('script')).toBeNull();
      expect(metaOf(page, 'robots')).toBe('noindex');
    });
  });

  test('every version of a page lists the same versions, itself included', () => {
    for (const { path } of Object.values(PAGES)) {
      const listed = alternatesOf(pageOf(built, fileAt(path)));
      expect(listed).toEqual([
        ...LANGUAGES.map((l) => [l.code, SITE + addressOf(path, l.code)]),
        ['x-default', SITE + path],
      ]);
      for (const language of translated) {
        const page = pageOf(built, fileAt(addressOf(path, language)));
        expect(alternatesOf(page)).toEqual(listed);
      }
    }
  });

  test('only addresses with no language look for the visitor’s', () => {
    for (const file of ['index.html', 'contact.html']) {
      expect(scriptsOf(pageOf(built, file)).inline).toHaveLength(1);
    }
    for (const file of ['vi.html', 'vi/contact.html', 'login/email.html']) {
      expect(scriptsOf(pageOf(built, file)).inline).toEqual([]);
    }
  });

  test('every page of the app starts it', () => {
    const start = scriptsOf(pageOf(built, 'index.html')).app;
    expect(start).toMatch(/^\/assets\//);
    for (const file of ['contact.html', 'login/email.html', 'vi.html']) {
      expect(scriptsOf(pageOf(built, file)).app).toBe(start);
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
      expect(first?.textContent).toContain('*{transition:none!important}');
    }
  });

  describe('its HTML is what React draws', () => {
    afterEach(() => {
      cleanup();
      window.history.replaceState(null, '', '/');
      setTabLanguage('en');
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

    const headings: [string, string][] = [
      ['/', 'Online clipboard: send anything to any device'],
      ['/contact', 'Get in touch'],
      ...translated.flatMap((l): [string, string][] => [
        [`/${l}`, textsIn(l)('hero.title').replace(/<\/?keyword>/g, '')],
        [`/${l}/contact`, textsIn(l)('contact.title')],
      ]),
    ];
    test.each(headings)('%s', async (path, heading) => {
      const root = rootOf(pageOf(built, fileAt(path)));
      expect(root.querySelectorAll('h1')).toHaveLength(1);
      expect(root.querySelector('h1')?.textContent).toBe(heading);

      window.history.replaceState(null, '', path);
      const language = splitAddress(path).language ?? 'en';
      await loadLanguage(language);
      setTabLanguage(language);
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
      if (path.endsWith('/contact')) {
        container.querySelector('#home')?.remove();
      }
      // The one thing only the browser knows: its paste shortcut.
      const drawn = textOf(container)?.replace(
        t('start.whatToDropShortcut', { shortcut: 'Ctrl+V' }),
        t('start.whatToDrop'),
      );
      expect(textOf(root)).toBe(drawn);
      expect(shapeOf(root)).toEqual(shapeOf(container));
    });
  });
});
