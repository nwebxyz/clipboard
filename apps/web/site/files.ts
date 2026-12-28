import type { AppConfig } from '../src/config';
import { addressOf } from '../src/i18n/address';
import { textsIn } from '../src/i18n/all';
import {
  DEFAULT_LANGUAGE,
  htmlLangOf,
  type Language,
  LANGUAGES,
} from '../src/i18n/languages';
import { features, lead, steps } from '../src/ui/layout/aboutText';
import { questions, securityModelUrl } from '../src/ui/layout/questions';
import {
  alternatesOf,
  type Page,
  PAGES,
  pageMeta,
  pagesIn,
} from '../src/ui/pageMeta';

/*
 * What the build writes for search engines, link previews and AI crawlers
 * (plugin.ts): each page's head, robots.txt, sitemap.xml and llms.txt. What
 * needs a full URL is there only with `VITE_SITE_URL`. llms.txt is in English
 * only: assistants translate by themselves.
 */

const NAME = 'clipboard.now';
/** In public/, 1200×630. */
const SHARE_IMAGE = '/share-image.png';

/** What a page's head says. */
export interface Head {
  title: string;
  description?: string;
  language: Language;
  /** The app's page it's of. Undefined for one to keep out of search. */
  page?: Page;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};
export const escapeHtml = (text: string) =>
  text.replace(/[&<>"]/g, (c) => ESCAPES[c] ?? c);

const meta = (key: 'name' | 'property', name: string, content: string) =>
  `<meta ${key}="${name}" content="${escapeHtml(content)}" />`;

/** The app, as schema.org describes one, in the home page's `language`. */
function structuredData(
  config: AppConfig,
  siteUrl: string,
  language: Language,
): string {
  const t = textsIn(language);
  const data = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: NAME,
    url: siteUrl + addressOf(PAGES.home.path, language),
    inLanguage: htmlLangOf(language),
    description: pageMeta(t, 'home').description,
    image: `${siteUrl}${SHARE_IMAGE}`,
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: 'Any',
    browserRequirements: 'Requires JavaScript',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    featureList: features(t, false).map((feature) => feature.title),
    ...(config.githubUrl !== undefined && { sameAs: [config.githubUrl] }),
  };
  // No "<": nothing in it can end the script element.
  const json = JSON.stringify(data).replace(/</g, String.raw`\u003c`);
  return `<script type="application/ld+json">${json}</script>`;
}

const ogLocaleOf = (language: Language) =>
  LANGUAGES.find((l) => l.code === language)?.ogLocale ?? language;

/** The tags of a page's head that are its own. */
export function headTags(head: Head, config: AppConfig): string {
  const { title, description, language, page } = head;
  const { siteUrl } = config;
  const tags = [`<title>${escapeHtml(title)}</title>`];
  if (description !== undefined) {
    tags.push(meta('name', 'description', description));
  }
  if (page === undefined) {
    tags.push(meta('name', 'robots', 'noindex'));
    return tags.join('\n    ');
  }
  tags.push(
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', NAME),
    meta('property', 'og:title', title),
    meta('property', 'og:locale', ogLocaleOf(language)),
  );
  if (description !== undefined) {
    tags.push(meta('property', 'og:description', description));
  }
  if (siteUrl !== undefined) {
    const url = siteUrl + addressOf(PAGES[page].path, language);
    tags.push(
      `<link rel="canonical" href="${escapeHtml(url)}" />`,
      ...alternatesOf(page).map(
        ({ hreflang, path }) =>
          `<link rel="alternate" hreflang="${hreflang}" href="${escapeHtml(siteUrl + path)}" />`,
      ),
      meta('property', 'og:url', url),
      meta('property', 'og:image', siteUrl + SHARE_IMAGE),
      meta('property', 'og:image:width', '1200'),
      meta('property', 'og:image:height', '630'),
      meta(
        'property',
        'og:image:alt',
        pageMeta(textsIn(language), 'home').title,
      ),
      meta('name', 'twitter:card', 'summary_large_image'),
    );
    if (page === 'home') {
      tags.push(structuredData(config, siteUrl, language));
    }
  }
  return tags.join('\n    ');
}

/** Every crawler may read everything, those that train AI models too. */
export function robotsTxt({ siteUrl }: AppConfig): string {
  const everyone = 'User-agent: *\nAllow: /\n';
  return siteUrl === undefined
    ? everyone
    : `${everyone}\nSitemap: ${siteUrl}/sitemap.xml\n`;
}

/** The pages to find in search, each in every language it's in. */
export function sitemapXml(config: AppConfig): string | undefined {
  const { siteUrl } = config;
  if (siteUrl === undefined) {
    return undefined;
  }
  const paths = pagesIn(config).flatMap((page) => {
    const { path, languages } = PAGES[page];
    return languages.map((language) => addressOf(path, language));
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...paths.map(
      (path) => `  <url><loc>${escapeHtml(siteUrl + path)}</loc></url>`,
    ),
    '</urlset>',
    '',
  ].join('\n');
}

/** The home page's words as Markdown, for AI assistants (llmstxt.org). */
export function llmsTxt(config: AppConfig): string | undefined {
  const { siteUrl, githubUrl, contactEmail } = config;
  if (siteUrl === undefined) {
    return undefined;
  }
  const login = config.auth.provider !== 'none';
  const t = textsIn(DEFAULT_LANGUAGE);
  return [
    `# ${NAME}`,
    `> ${pageMeta(t, 'home').description}`,
    lead(t),
    '## How it works',
    steps(t)
      .map((step, i) => `${i + 1}. **${step.title}**: ${step.text}`)
      .join('\n'),
    '## Features',
    features(t, login)
      .map(({ title, text }) => `- **${title}**: ${text}`)
      .join('\n'),
    '## Common questions',
    ...questions(t, login, githubUrl).flatMap(({ q, a }) => [`### ${q}`, a]),
    '## Links',
    [
      `- [Open ${NAME}](${siteUrl}${PAGES.home.path})`,
      ...(contactEmail === undefined
        ? []
        : [`- [Contact](${siteUrl}${PAGES.contact.path})`]),
      ...(githubUrl === undefined
        ? []
        : [
            `- [Source code](${githubUrl})`,
            `- [Security model](${securityModelUrl(githubUrl)})`,
          ]),
    ].join('\n'),
  ]
    .join('\n\n')
    .concat('\n');
}
