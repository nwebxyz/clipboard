import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'vite';
import { EMAIL_LINK_PATH } from '../src/client/login';
import type { AppConfig } from '../src/config';
import { textsIn } from '../src/i18n/all';
import type { renderPage } from '../src/prerender';
import { type Page, PAGE_PATHS, pageMeta } from '../src/ui/pageMeta';
import {
  escapeHtml,
  type Head,
  headTags,
  llmsTxt,
  robotsTxt,
  sitemapXml,
} from './files';

/*
 * The site around the app: an HTML file for each page, with a head of its own,
 * a 404 page, and the files crawlers ask for (files.ts).
 *
 * The 404 page is why each page needs its file: a static host that finds one
 * (Cloudflare Pages does) answers any address without a file with it, and a
 * 404 status, where it would have sent index.html with a 200.
 */

const HEAD = '<!--page-head-->';
const ROOT = '<div id="root"></div>';
const t = textsIn('en');

const headOf = (page: Page): Head => ({
  ...pageMeta(t, page),
  path: PAGE_PATHS[page],
});

/** `/contact` → `contact.html`, which a static host serves at `/contact`. */
const fileOf = (path: string) => `${path.slice(1) || 'index'}.html`;

/** `html` with `part` in place of `slot`, which it must have. */
function fill(html: string, slot: string, part: string): string {
  if (!html.includes(slot)) {
    throw new Error(`index.html has no ${slot}`);
  }
  return html.replace(slot, () => part);
}

/** The 404 page: the built page's styles and icons, and none of its scripts. */
function notFoundHtml(html: string, logo: string, config: AppConfig): string {
  const head = headTags({ title: t('meta.notFoundTitle') }, config);
  const still = html
    .replace(/\s*<script\b[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/\s*<link\b[^>]*\brel="modulepreload"[^>]*>/g, '');
  return fill(
    fill(still, HEAD, head),
    ROOT,
    `<div class="viewport">
      <header>
        <div class="wrap">
          <a class="logo" href="/">
            ${logo.trim()}
            <span class="wordmark">clipboard<span>.now</span></span>
          </a>
        </div>
      </header>
      <main class="link-page">
        <div class="link-card">
          <h1>${escapeHtml(t('notFound.title'))}</h1>
          <p class="link-text">${escapeHtml(t('notFound.text'))}</p>
          <a class="btn btn-primary link-action" href="/">${escapeHtml(t('notFound.home'))}</a>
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
        : fill(html, HEAD, headTags(headOf('home'), config)),
    async generateBundle(_, bundle) {
      const index = bundle['index.html'];
      if (index?.type !== 'asset') {
        throw new Error('The build has no index.html');
      }
      const html = String(index.source);
      const render = config.prerender ? await loadRenderPage(root) : undefined;
      const pageHtml = (page: Page) =>
        fill(
          fill(html, HEAD, headTags(headOf(page), config)),
          ROOT,
          `<div id="root">${render?.(page, config) ?? ''}</div>`,
        );
      const emit = (fileName: string, source: string | undefined) => {
        if (source !== undefined) {
          this.emitFile({ type: 'asset', fileName, source });
        }
      };

      index.source = pageHtml('home');
      if (config.contactEmail !== undefined) {
        emit(fileOf(PAGE_PATHS.contact), pageHtml('contact'));
      }
      if (config.auth.provider === 'firebase' && config.auth.emailLink) {
        const head = headTags({ title: t('meta.emailLinkTitle') }, config);
        emit(fileOf(EMAIL_LINK_PATH), fill(html, HEAD, head));
      }
      const logo = readFileSync(join(publicDir, 'favicon.svg'), 'utf8');
      emit('404.html', notFoundHtml(html, logo, config));
      emit('robots.txt', robotsTxt(config));
      emit('sitemap.xml', sitemapXml(config));
      emit('llms.txt', llmsTxt(config));
    },
  };
}
