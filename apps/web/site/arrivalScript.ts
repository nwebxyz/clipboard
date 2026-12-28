import { DEFAULT_LANGUAGE, LANGUAGES } from '../src/i18n/languages';
import { type Page, PAGES } from '../src/ui/pageMeta';

/**
 * What a prerendered page with no language in its address runs in its head.
 * The page holds English, and the app may be about to draw another language in
 * its place (src/startLanguage.ts): this hides the English meanwhile, or it
 * would flash by. The class it sets works through a rule inside `#root`
 * (src/prerender.tsx), which goes when React draws. Without the app, the
 * English shows after 3 seconds.
 *
 * It decides as `detectLanguage` does (its test compares them), and leaves the
 * page alone when it can't tell. Where a content security policy blocks it,
 * the English flashes by, and that's all.
 */
export function arrivalScript(page: Page): string {
  const all = JSON.stringify(LANGUAGES.map((l) => l.code));
  const here = JSON.stringify(PAGES[page].languages);
  const english = JSON.stringify(DEFAULT_LANGUAGE);
  return `(function () {
  try {
    if (new URLSearchParams(location.search).get('lang') === ${english}) return;
    var known = function (code) { return ${all}.indexOf(code) >= 0; };
    var language =
      document.cookie.split(';').map(function (pair) {
        var parts = pair.trim().split('=');
        return parts[0] === 'lang' ? parts[1] : '';
      }).filter(known)[0] ||
      navigator.languages.map(function (tag) {
        return tag.split('-')[0].toLowerCase();
      }).filter(known)[0] || ${english};
    if (language === ${english} || ${here}.indexOf(language) < 0) return;
    var classes = document.documentElement.classList;
    classes.add('arriving');
    setTimeout(function () { classes.remove('arriving'); }, 3000);
  } catch (e) {}
})();`;
}
