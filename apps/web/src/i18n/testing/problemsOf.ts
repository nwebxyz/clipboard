/*
 * What's wrong with a language's texts, against English: for the test that
 * keeps every language complete (locales.test.ts).
 */

const FORM = /_(zero|one|two|few|many|other)$/;

/** Every text by its full key: `menu.home`. */
function flat(texts: object, prefix = ''): Map<string, string> {
  return new Map(
    Object.entries(texts).flatMap(([key, value]) =>
      typeof value === 'object' && value !== null
        ? [...flat(value, `${prefix}${key}.`)]
        : [[`${prefix}${key}`, String(value)] as const],
    ),
  );
}

/**
 * Its places for values and its tags, each once. Not the count: a form may
 * say "an item".
 */
function placesOf(text: string): string {
  const found = text.match(/\{\{.*?\}\}|<\/?[\w-]+ ?\/?>/g) ?? [];
  const places = new Set(found.filter((place) => place !== '{{count}}'));
  return [...places].sort().join(' ') || 'nothing';
}

export function problemsOf(
  texts: object,
  english: object,
  language: string,
): string[] {
  const own = flat(texts);
  const source = flat(english);
  const forms = new Intl.PluralRules(language).resolvedOptions()
    .pluralCategories;

  /** Each key the language needs, and the English text it stands for. */
  const needed = new Map<string, string>();
  for (const [key, text] of source) {
    const base = key.replace(FORM, '');
    const other = source.get(`${base}_other`);
    if (base === key || other === undefined) {
      needed.set(key, text);
      continue;
    }
    for (const form of forms) {
      needed.set(`${base}_${form}`, other);
    }
  }

  const problems: string[] = [];
  for (const [key, text] of needed) {
    const found = own.get(key);
    if (found === undefined) {
      problems.push(`${key}: missing`);
    } else if (found.trim() === '') {
      problems.push(`${key}: empty`);
    } else if (placesOf(found) !== placesOf(text)) {
      problems.push(
        `${key}: has ${placesOf(found)}, English has ${placesOf(text)}`,
      );
    }
  }
  for (const key of own.keys()) {
    // A plural form this Node's language data has no use for: some browsers
    // may ask for it.
    const spare = FORM.test(key) && source.has(key.replace(FORM, '_other'));
    if (!needed.has(key) && !spare) {
      problems.push(`${key}: not in English`);
    }
  }
  return problems;
}
