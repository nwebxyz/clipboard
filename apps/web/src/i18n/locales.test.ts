import { describe, expect, test } from 'vitest';
import { TEXTS } from './all';
import { LANGUAGES } from './languages';
import { problemsOf } from './testing/problemsOf';

/*
 * Every language has every text (apps/web/CLAUDE.md, "Languages"): what's
 * missing here would show in English on a translated page.
 */

describe('what the check finds', () => {
  const source = {
    greeting: 'Hello {{name}}',
    link: 'Read <a>this</a>',
    items_one: '{{count}} item',
    items_other: '{{count}} items',
  };
  const good = {
    greeting: 'Bonjour {{name}}',
    link: 'Lisez <a>ceci</a>',
    items_one: '{{count}} élément',
    items_many: '{{count}} d’éléments',
    items_other: '{{count}} éléments',
  };

  test('nothing in a complete language', () => {
    expect(problemsOf(good, source, 'fr')).toEqual([]);
  });

  test('a text that is missing', () => {
    const { greeting: _, ...rest } = good;
    expect(problemsOf(rest, source, 'fr')).toEqual(['greeting: missing']);
  });

  test('a text English lacks', () => {
    expect(problemsOf({ ...good, extra: 'x' }, source, 'fr')).toEqual([
      'extra: not in English',
    ]);
  });

  test('places and tags that differ', () => {
    expect(
      problemsOf(
        { ...good, greeting: 'Bonjour {{nom}}', link: 'Lisez ceci' },
        source,
        'fr',
      ),
    ).toEqual([
      'greeting: has {{nom}}, English has {{name}}',
      'link: has nothing, English has </a> <a>',
    ]);
  });

  test('a plural form the language needs', () => {
    const { items_many: _, ...rest } = good;
    expect(problemsOf(rest, source, 'fr')).toEqual(['items_many: missing']);
  });

  test('no plural form the language has no use for', () => {
    const { items_one: _, items_many: __, ...rest } = good;
    expect(problemsOf(rest, source, 'zh')).toEqual([]);
  });

  // Browsers differ in the forms they ask for: Vietnamese got its "one" late.
  test('a form only some browsers ask for is no problem', () => {
    expect(problemsOf(good, source, 'zh')).toEqual([]);
  });

  test('a text with nothing in it, at any depth', () => {
    expect(
      problemsOf({ menu: { home: ' ' } }, { menu: { home: 'Home' } }, 'fr'),
    ).toEqual(['menu.home: empty']);
  });
});

describe('every language is complete', () => {
  test.each(LANGUAGES.map((l) => l.code))('%s', (code) => {
    expect(problemsOf(TEXTS[code], TEXTS.en, code)).toEqual([]);
  });
});
