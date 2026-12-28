import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin, type Rollup } from 'vite';
import { EMAIL_LINK_PATH } from '../src/client/login';
import type { AppConfig } from '../src/config';
import { addressOf } from '../src/i18n/address';
import { textsIn } from '../src/i18n/all';
import {
  DEFAULT_LANGUAGE,
  htmlLangOf,
  type Language,
  LANGUAGES,
} from '../src/i18n/languages';
import type { renderPage } from '../src/prerender';
import { type Page, PAGES, pageMeta, pagesIn } from '../src/ui/pageMeta';
import { arrivalScript } from './arrivalScript';
import {
  escapeHtml,
  type Head,
  headTags,
  llmsTxt,
  robotsTxt,
  sitemapXml,
} from './files';

/*
 * The site around the app: an HTML file for each page in each language, with a
 * head of its own, a 404 page in each, and the files crawlers ask for
 * (files.ts).
 *
 * The 404 page is why each page needs its file: a static host that finds one
 * (Cloudflare Pages does) answers any address without a file with it, and a
 * 404 status, where it would have sent index.html with a 200.
 */

const HEAD = '<!--page-head-->';
const ROOT = '<div id="root"></div>';
const HTML_LANG = '<html lang="en">';

const headOf = (page: Page, language: Language): Head => ({
  ...pageMeta(textsIn(language), page),
  language,
  page,
});

/** `/vi/contact` → `vi/contact.html`, which a static host serves at `/vi/contact`. */
const fileOf = (path: string) => `${path.slice(1) || 'index'}.html`;

/** `html` with `part` in place of `slot`, which it must have. */
function fill(html: string, slot: string, part: string): string {
  if (!html.includes(slot)) {
    throw new Error(`index.html has no ${slot}`);
  }
  return html.replace(slot, () => part);
}

const inLanguage = (html: string, language: Language) =>
  fill(html, HTML_LANG, `<html lang="${htmlLangOf(language)}">`);

/**
 * The 404 page: the built page's styles and icons, and none of its scripts.
 * A host that looks for the nearest one (Cloudflare Pages does) answers
 * `/vi/nothing` with `vi/404.html`.
 */
function notFoundHtml(
  html: string,
  logo: string,
  language: Language,
  config: AppConfig,
): string {
  const t = textsIn(language);
  const home = addressOf(PAGES.home.path, language);
  const head = headTags({ title: t('meta.notFoundTitle'), language }, config);
  const still = html
    .replace(/\s*<script\b[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/\s*<link\b[^>]*\brel="modulepreload"[^>]*>/g, '');
  return fill(
    fill(inLanguage(still, language), HEAD, head),
    ROOT,
    `<div class="viewport">
      <header>
        <div class="wrap">
          <a class="logo" href="${home}">
            ${logo.trim()}
            <span class="wordmark">clipboard<span>.now</span></span>
          </a>
        </div>
      </header>
      <main class="link-page">
        <div class="link-card">
          <h1>${escapeHtml(t('notFound.title'))}</h1>
          <p class="link-text">${escapeHtml(t('notFound.text'))}</p>
          <a class="btn btn-primary link-action" href="${home}">${escapeHtml(t('notFound.home'))}</a>
        </div>
      </main>
    </div>`,
  );
}

/**
 * `renderPage` (src/prerender.tsx), compiled for Node by a build of its own
 * with the same configuration. Its folder is under node_modules, where the
 * packages it imports are found and Git doesn't look.
 */
async function loadRenderPage(root: string): Promise<typeof renderPage> {
  const parent = join(root, 'node_modules');
  mkdirSync(parent, { recursive: true });
  const outDir = mkdtempSync(join(parent, '.prerender-'));
  try {
    await build({
      root,
      logLevel: 'error',
      build: { ssr: 'src/prerender.tsx', outDir, copyPublicDir: false },
    });
    const url = pathToFileURL(join(outDir, 'prerender.js')).href;
    const module = (await import(url)) as { renderPage: typeof renderPage };
    return module.renderPage;
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

/**
 * The tag that has a page's texts on their way with the app's script: the
 * script itself asks for them only once it runs. English is in the script.
 */
function preloadTexts(bundle: Rollup.OutputBundle, language: Language): string {
  if (language === DEFAULT_LANGUAGE) {
    return '';
  }
  const file = Object.values(bundle).find(
    (part) =>
      part.type === 'chunk' &&
      part.facadeModuleId?.endsWith(`/locales/${language}.json`),
  );
  if (file === undefined) {
    throw new Error(`The build has no texts in ${language}`);
  }
  return `\n    <link rel="modulepreload" crossorigin href="/${file.fileName}" />`;
}

export function sitePages(config: AppConfig): Plugin {
  let root = '';
  let publicDir = '';
  return {
    name: 'clipboard:site-pages',
    // After Vite has written index.html, with its scripts and styles.
    enforce: 'post',
    apply: (_, { isSsrBuild }) => isSsrBuild !== true,
    configResolved(resolved) {
      root = resolved.root;
      publicDir = resolved.publicDir;
    },
    // The dev server sends index.html for every page. A build fills in each
    // page's head below.
    transformIndexHtml: (html, { server }) =>
      server === undefined
        ? html
        : fill(html, HEAD, headTags(headOf('home', DEFAULT_LANGUAGE), config)),
    async generateBundle(_, bundle) {
      const index = bundle['index.html'];
      if (index?.type !== 'asset') {
        throw new Error('The build has no index.html');
      }
      const html = String(index.source);
      const render = config.prerender ? await loadRenderPage(root) : undefined;
      const pageHtml = (page: Page, language: Language) => {
        // Before anything the page loads: a stylesheet would hold it back.
        const arrival =
          render !== undefined && language === DEFAULT_LANGUAGE
            ? `<script>${arrivalScript(page)}</script>\n    `
            : '';
        const head = headTags(headOf(page, language), config);
        return fill(
          fill(
            inLanguage(html, language),
            HEAD,
            arrival + head + preloadTexts(bundle, language),
          ),
          ROOT,
          `<div id="root">${render?.(page, language, config) ?? ''}</div>`,
        );
      };
      const emit = (fileName: string, source: string | undefined) => {
        if (source !== undefined) {
          this.emitFile({ type: 'asset', fileName, source });
        }
      };

      for (const page of pagesIn(config)) {
        const { path, languages } = PAGES[page];
        for (const language of languages) {
          const file = fileOf(addressOf(path, language));
          if (file === index.fileName) {
            index.source = pageHtml(page, language);
          } else {
            emit(file, pageHtml(page, language));
          }
        }
      }
      if (config.auth.provider === 'firebase' && config.auth.emailLink) {
        // One address, the one Firebase has: the app finds the language.
        const language = DEFAULT_LANGUAGE;
        const title = textsIn(language)('meta.emailLinkTitle');
        const head = headTags({ title, language }, config);
        emit(fileOf(EMAIL_LINK_PATH), fill(html, HEAD, head));
      }
      const logo = readFileSync(join(publicDir, 'favicon.svg'), 'utf8');
      for (const { code } of LANGUAGES) {
        const folder = code === DEFAULT_LANGUAGE ? '' : `${code}/`;
        emit(`${folder}404.html`, notFoundHtml(html, logo, code, config));
      }
      emit('robots.txt', robotsTxt(config));
      emit('sitemap.xml', sitemapXml(config));
      emit('llms.txt', llmsTxt(config));
    },
  };
}
