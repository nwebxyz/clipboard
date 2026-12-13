import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

/*
 * The page's icon is the mockup's own logo (design/home.html, the header's
 * `.logo` mark), so the browser doesn't ask for a /favicon.ico that isn't
 * there. A favicon can't read the page's CSS variables, so its colours are
 * the mockup's token values.
 */

const read = (path: string) =>
  readFileSync(`${import.meta.dirname}/${path}`, 'utf8');

/** The shapes of an SVG, each as its tag and attributes, with colours. */
function shapesOf(svg: string, colour: (attrs: string) => string | undefined) {
  return [...svg.matchAll(/<(path|rect)\b([^>]*?)\/?>/g)].map((m) => {
    const attrs = m[2] ?? '';
    const geometry = Object.fromEntries(
      [...attrs.matchAll(/\b(d|x|y|width|height|rx)="([^"]*)"/g)].map((a) => [
        a[1],
        a[2],
      ]),
    );
    return { tag: m[1], ...geometry, stroke: colour(attrs) };
  });
}

describe('the favicon', () => {
  const html = read('../index.html');
  const mockup = read('../../../design/home.html');

  test('index.html names it, as an SVG served from public/', () => {
    const link = /<link\b[^>]*\brel="icon"[^>]*>/.exec(html)?.[0] ?? '';
    expect(link).toContain('type="image/svg+xml"');
    expect(link).toContain('href="/favicon.svg"');
  });

  test("is the mockup's header logo, in the mockup's colours", () => {
    const tokens = Object.fromEntries(
      [...mockup.matchAll(/--(deep|brand):\s*(#[0-9a-f]{6})/gi)].map((m) => [
        m[1],
        m[2],
      ]),
    );
    const logo =
      /<a class="logo"[^>]*>\s*(<svg[\s\S]*?<\/svg>)/.exec(mockup)?.[1] ?? '';
    const expected = shapesOf(logo, (attrs) => {
      const token = /stroke:\s*var\(--(\w+)\)/.exec(attrs)?.[1];
      return token === undefined ? undefined : tokens[token];
    });
    expect(expected).toHaveLength(3);

    const favicon = read('../public/favicon.svg');
    expect(favicon).toMatch(
      /^<svg\b[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/,
    );
    expect(favicon).toContain('viewBox="0 0 24 24"');
    expect(favicon).toContain('stroke-width="2.2"');
    expect(
      shapesOf(favicon, (attrs) => /stroke="([^"]*)"/.exec(attrs)?.[1]),
    ).toEqual(expected);
  });
});
