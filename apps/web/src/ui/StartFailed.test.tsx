// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { i18n, loadLanguage } from '../i18n';
import { StartFailed } from './StartFailed';

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

test('the page and its title are in the visitor’s language', async () => {
  // As at `/`, whose HTML file is in English.
  document.title = 'Online clipboard: send anything to any device';
  await loadLanguage('vi');
  await i18n.changeLanguage('vi');
  render(<StartFailed />);
  expect(screen.getByRole('alert')).toHaveTextContent('Không khởi động được');
  expect(document.title).toMatch(/^Clipboard online: .+ · clipboard\.now$/);
});
