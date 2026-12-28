import { afterEach, expect, test } from 'vitest';
import { i18n, loadLanguage } from '../i18n';
import { LANGUAGES } from '../i18n/languages';
import { DEMO_LABEL } from './label';

afterEach(() => i18n.changeLanguage('en'));

test('the demo’s label is in the page’s language, each its own', async () => {
  const labels = new Set<string>();
  for (const { code } of LANGUAGES) {
    await loadLanguage(code);
    await i18n.changeLanguage(code);
    labels.add(DEMO_LABEL.say());
  }
  expect(labels.size).toBe(LANGUAGES.length);
  expect(labels).toContain('Demo · nothing leaves this tab');
  expect(labels).toContain('Demo · mọi thứ chỉ ở trong thẻ này');
});
