import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { type MouseEvent, useState } from 'react';
import { type Language, LANGUAGES, t, useLanguage } from '../../i18n';
import { addressOf } from '../../i18n/address';
import { DEFAULT_LANGUAGE, htmlLangOf } from '../../i18n/languages';
import { Icon } from '../icons';
import { opensElsewhere, type Page, usePage } from '../page';
import { PAGES } from '../pageMeta';
import { switchLanguage } from '../switchLanguage';

/** The page's language, by its name in itself. */
export function useLanguageLabel(): string {
  const language = useLanguage();
  return LANGUAGES.find((l) => l.code === language)?.label ?? language;
}

/**
 * Where `page` is in `language`, or the home page when it isn't in it. English
 * asks for itself: its plain address would open in the browser's language.
 */
function hrefIn(page: Page, language: Language): string {
  const { path } = PAGES[page].languages.includes(language)
    ? PAGES[page]
    : PAGES.home;
  const address = addressOf(path, language);
  return language === DEFAULT_LANGUAGE ? `${address}?lang=en` : address;
}

/**
 * The languages, each by its name in itself, the page's own ticked. Each is a
 * link to this page in it, for a new tab; a plain click changes this tab
 * (`switchLanguage`). It closes once the page has changed, and says so when
 * it couldn't. `anchor` is the button it opened from, null while it's closed.
 */
export function LanguageMenu({
  anchor,
  onClose,
}: {
  anchor: HTMLElement | null;
  onClose(): void;
}) {
  const page = usePage();
  const shown = useLanguage();
  const [failed, setFailed] = useState<string | null>(null);
  const close = () => {
    setFailed(null);
    onClose();
  };

  const pick = async (
    e: MouseEvent<HTMLElement>,
    { code, label }: (typeof LANGUAGES)[number],
  ) => {
    if (opensElsewhere(e)) {
      return;
    }
    e.preventDefault();
    setFailed(null);
    if (await switchLanguage(code)) {
      close();
    } else {
      setFailed(label);
    }
  };

  return (
    <Menu
      anchorEl={anchor}
      open={anchor !== null}
      onClose={close}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      slotProps={{ list: { 'aria-label': t('header.language') } }}
    >
      {LANGUAGES.map((language) => (
        <MenuItem
          key={language.code}
          component="a"
          role="menuitemradio"
          aria-checked={language.code === shown}
          selected={language.code === shown}
          href={hrefIn(page, language.code)}
          hrefLang={language.code}
          className="language"
          onClick={(e: MouseEvent<HTMLElement>) => void pick(e, language)}
        >
          <span className="language-check">
            {language.code === shown && <Icon name="check" size={16} />}
          </span>
          <span lang={htmlLangOf(language.code)}>{language.label}</span>
        </MenuItem>
      ))}
      {failed !== null && (
        <li className="language-failed" role="alert">
          {t('failed.language', { language: failed })}
        </li>
      )}
    </Menu>
  );
}
