import { afterEach, expect, test } from 'vitest';
import { currentLanguage, i18n, t } from '.';

afterEach(async () => {
  i18n.removeResourceBundle('fr', 'translation');
  await i18n.changeLanguage('en');
});

test('English is there from the start, with nothing to wait for', () => {
  expect(currentLanguage()).toBe('en');
  expect(t('header.home')).toBe('Home');
});

test('a text the language lacks shows in English', async () => {
  i18n.addResourceBundle('fr', 'translation', { header: { home: 'Accueil' } });
  await i18n.changeLanguage('fr');
  expect(t('header.home')).toBe('Accueil');
  expect(t('header.contact')).toBe('Contact');
});

// Names come from other people's devices.
test('a value shows exactly as it is, whatever it looks like', () => {
  i18n.addResourceBundle('en', 'translation', { test: 'From {{name}}' }, true);
  const from = t as (key: string, values: object) => string;
  for (const name of ['{{count}}', '$t(header.home)', '<b>x</b>', "a & 'b'"]) {
    expect(from('test', { name, count: 3 })).toBe(`From ${name}`);
  }
});
