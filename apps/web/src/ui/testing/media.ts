/*
 * The screen as media queries see it. jsdom has no `matchMedia`, so without
 * this a test runs as on a desktop with a mouse.
 */

/** A phone: narrow, and its main pointer is a finger. */
export function setPhone(): void {
  setMedia((query) => /max-width|pointer: coarse/.test(query));
}

/** A desktop's window made narrow: its main pointer is still a mouse. */
export function setNarrowWindow(): void {
  setMedia((query) => query.includes('max-width'));
}

/** Back to no `matchMedia`, after each test that set one. */
export function resetMedia(): void {
  Reflect.deleteProperty(window, 'matchMedia');
}

function setMedia(matches: (query: string) => boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) =>
      Object.assign(new EventTarget(), {
        media: query,
        matches: matches(query),
      }),
  });
}
