import type { AppConfig } from '../src/config';
import { textsIn } from '../src/i18n/all';
import { features, lead, steps } from '../src/ui/layout/aboutText';
import { questions, securityModelUrl } from '../src/ui/layout/questions';
import { PAGE_PATHS, pageMeta } from '../src/ui/pageMeta';

/*
 * What the build writes for search engines, link previews and AI crawlers
 * (plugin.ts): each page's head, robots.txt, sitemap.xml and llms.txt. What
 * needs a full URL is there only with `VITE_SITE_URL`.
 */

const NAME = 'clipboard.now';
const t = textsIn('en');
/** In public/, 1200×630. */
const SHARE_IMAGE = '/share-image.png';

/** What a page's head says. */
export interface Head {
  title: string;
  description?: string;
  /** Where it is. Undefined for a page to keep out of search. */
  path?: string;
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

/** The app, as schema.org describes one. */
function structuredData(config: AppConfig, siteUrl: string): string {
  const data = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: NAME,
    url: `${siteUrl}/`,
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

/** The tags of a page's head that are its own. */
export function headTags(head: Head, config: AppConfig): string {
  const { title, description, path } = head;
  const { siteUrl } = config;
  const tags = [`<title>${escapeHtml(title)}</title>`];
  if (description !== undefined) {
    tags.push(meta('name', 'description', description));
  }
  if (path === undefined) {
    tags.push(meta('name', 'robots', 'noindex'));
    return tags.join('\n    ');
  }
  tags.push(
    meta('property', 'og:type', 'website'),
    meta('property', 'og:site_name', NAME),
    meta('property', 'og:title', title),
  );
  if (description !== undefined) {
    tags.push(meta('property', 'og:description', description));
  }
  if (siteUrl !== undefined) {
    tags.push(
      `<link rel="canonical" href="${escapeHtml(siteUrl + path)}" />`,
      meta('property', 'og:url', siteUrl + path),
      meta('property', 'og:image', siteUrl + SHARE_IMAGE),
      meta('property', 'og:image:width', '1200'),
      meta('property', 'og:image:height', '630'),
      meta('property', 'og:image:alt', pageMeta(t, 'home').title),
      meta('name', 'twitter:card', 'summary_large_image'),
    );
    if (path === PAGE_PATHS.home) {
      tags.push(structuredData(config, siteUrl));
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

/** The pages to find in search. */
export function sitemapXml(config: AppConfig): string | undefined {
  const { siteUrl, contactEmail } = config;
  if (siteUrl === undefined) {
    return undefined;
  }
  const paths = [
    PAGE_PATHS.home,
    ...(contactEmail === undefined ? [] : [PAGE_PATHS.contact]),
  ];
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
      `- [Open ${NAME}](${siteUrl}${PAGE_PATHS.home})`,
      ...(contactEmail === undefined
        ? []
        : [`- [Contact](${siteUrl}${PAGE_PATHS.contact})`]),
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
