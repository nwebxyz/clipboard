import { afterEach, expect, test } from 'vitest';
import { i18n } from '.';
import { messageOf } from './message';

afterEach(async () => {
  i18n.removeResourceBundle('fr', 'translation');
  await i18n.changeLanguage('en');
});

test('a message kept while the language changes says the new one', async () => {
  const kept = messageOf('header.home');
  expect(kept.say()).toBe('Home');
  i18n.addResourceBundle('fr', 'translation', { header: { home: 'Accueil' } });
  await i18n.changeLanguage('fr');
  expect(kept.say()).toBe('Accueil');
});
