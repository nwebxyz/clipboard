import { describe, expect, test } from 'vitest';
import { type AppConfig, readConfig } from '../src/config';
import { headTags, llmsTxt, robotsTxt, sitemapXml } from './files';

const SITE = 'https://clip.example.test';

const config = (env: Record<string, string> = {}): AppConfig =>
  readConfig({ VITE_API_URL: '/', VITE_SITE_URL: SITE, ...env }, 'build');

describe('robots.txt', () => {
  test('lets every crawler read everything, and says where the sitemap is', () => {
    expect(robotsTxt(config())).toBe(
      `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`,
    );
  });

  test('names no sitemap when the build has no address', () => {
    expect(robotsTxt(config({ VITE_SITE_URL: '' }))).toBe(
      'User-agent: *\nAllow: /\n',
    );
  });
});

describe('sitemap.xml', () => {
  const urls = (c: AppConfig) =>
    [...(sitemapXml(c) ?? '').matchAll(/<loc>([^<]*)<\/loc>/g)].map(
      (m) => m[1],
    );

  test('lists the pages', () => {
    expect(urls(config())).toEqual([`${SITE}/`, `${SITE}/contact`]);
  });

  test('leaves Contact out when there is no such page', () => {
    expect(urls(config({ VITE_CONTACT_EMAIL: '' }))).toEqual([`${SITE}/`]);
  });

  test('needs an address: a sitemap holds full URLs only', () => {
    expect(sitemapXml(config({ VITE_SITE_URL: '' }))).toBeUndefined();
  });
});

describe('llms.txt', () => {
  test('says what the app is, and answers its common questions', () => {
    const text = llmsTxt(config()) ?? '';
    expect(text).toMatch(/^# clipboard\.now\n\n> /);
    expect(text).toMatch(/end-to-end encrypted/i);
    expect(text).toContain('### Can clipboard.now read what I send?');
    expect(text).toContain(`${SITE}/contact`);
    expect(text).toContain('https://github.com/nwebxyz/clipboard');
  });

  test('says nothing about logging in when login is off', () => {
    expect(llmsTxt(config())).not.toMatch(/log in/i);
  });

  test('needs an address', () => {
    expect(llmsTxt(config({ VITE_SITE_URL: '' }))).toBeUndefined();
  });
});

describe('the head', () => {
  const HOME = { title: 'A <b> & "c"', description: 'It\'s "d"', path: '/' };

  test('escapes what it writes', () => {
    const tags = headTags(HOME, config());
    expect(tags).toContain('<title>A &lt;b&gt; &amp; &quot;c&quot;</title>');
    expect(tags).toContain('content="It\'s &quot;d&quot;"');
  });

  test('has the page address and a share image, by full URL', () => {
    const tags = headTags({ ...HOME, path: '/contact' }, config());
    expect(tags).toContain(`<link rel="canonical" href="${SITE}/contact" />`);
    expect(tags).toContain(`property="og:url" content="${SITE}/contact"`);
    expect(tags).toContain(
      `property="og:image" content="${SITE}/share-image.png"`,
    );
    expect(tags).not.toContain('noindex');
  });

  test('has neither when the build has no address', () => {
    const tags = headTags(HOME, config({ VITE_SITE_URL: '' }));
    expect(tags).toContain('<title>');
    expect(tags).not.toMatch(/canonical|og:url|og:image|ld\+json/);
  });

  test('a page with no path is kept out of search', () => {
    const tags = headTags({ title: 'Page not found' }, config());
    expect(tags).toContain('<meta name="robots" content="noindex" />');
    expect(tags).not.toMatch(/canonical|og:|ld\+json/);
  });

  test('only the home page describes the app as structured data', () => {
    const data = /<script type="application\/ld\+json">(.*?)<\/script>/s;
    const json = data.exec(headTags(HOME, config()))?.[1] ?? '';
    // Nothing in it can end the script element early.
    expect(json).not.toContain('<');
    const app = JSON.parse(json);
    expect(app).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'WebApplication',
      name: 'clipboard.now',
      url: `${SITE}/`,
      offers: { price: '0' },
    });
    expect(headTags({ ...HOME, path: '/contact' }, config())).not.toMatch(data);
  });
});
