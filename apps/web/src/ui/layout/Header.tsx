import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { type MouseEvent, useId, useState } from 'react';
import { t } from '../../i18n';
import { useLogIn } from '../dialogs/LoginDialog';
import { useAppInfo, useEngineState } from '../EngineContext';
import { Icon, Logo } from '../icons';
import { followLink, usePage, usePageHref } from '../page';
import { LanguageMenu, useLanguageLabel } from './LanguageMenu';
import { UserMenu } from './UserMenu';

const goHome = followLink('home');
const goToContact = followLink('contact');

/** What marks a nav link as the open page's. */
function markOpen(open: boolean) {
  return open ? ({ className: 'active', 'aria-current': 'page' } as const) : {};
}

/**
 * The page header. On desktop: Home, Contact, GitHub, the language and Log in,
 * or the user's chip with Log out (UserMenu.tsx) once logged in. On mobile
 * (home.css hides the nav links, the language and the demo label, and shows
 * the menu button): Log in or the chip, and a menu with Home, Contact, GitHub
 * and the language. Both open the same list of languages (LanguageMenu.tsx).
 * Contact shows only with a contact email, GitHub only with its URL.
 */
export function Header() {
  const logInAsAsked = useLogIn();
  const { demoLabel, githubUrl, contactEmail } = useAppInfo();
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const user = useEngineState((s) => s.user);
  const page = usePage();
  const homeHref = usePageHref('home');
  const contactHref = usePageHref('contact');
  const menuId = useId();
  const menuButtonId = useId();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuOpen = menuAnchor !== null;
  const closeMenu = () => setMenuAnchor(null);
  const language = useLanguageLabel();
  const [languagesAnchor, setLanguagesAnchor] = useState<HTMLElement | null>(
    null,
  );
  /** A menu item's click: to its page, and the menu closes. */
  const follow =
    (go: (e: MouseEvent<HTMLElement>) => void) =>
    (e: MouseEvent<HTMLElement>) => {
      go(e);
      closeMenu();
    };

  const logIn = () => {
    // In the click, so the browser allows the login window. One the person
    // gives up on leaves the page as it was: there is nothing to show.
    logInAsAsked().catch(() => {});
  };

  return (
    <header>
      <div className="wrap">
        <div
          className="header-brand"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            minWidth: 0,
          }}
        >
          <a
            className="logo"
            href={homeHref}
            style={{ flex: 'none' }}
            onClick={goHome}
          >
            <Logo />
            <span className="wordmark">
              clipboard<span>.now</span>
            </span>
          </a>
          {demoLabel !== undefined && (
            <span
              className="chip demo-label"
              title={demoLabel.say()}
              style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {demoLabel.say()}
            </span>
          )}
        </div>
        <nav>
          <a href={homeHref} onClick={goHome} {...markOpen(page === 'home')}>
            {t('header.home')}
          </a>
          {contactEmail !== undefined && (
            <a
              href={contactHref}
              onClick={goToContact}
              {...markOpen(page === 'contact')}
            >
              {t('header.contact')}
            </a>
          )}
          {githubUrl !== undefined && (
            <a
              href={githubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="gh"
              title="GitHub"
              aria-label="GitHub"
            >
              <Icon name="github" size={22} />
            </a>
          )}
          <button
            type="button"
            className="language-btn"
            aria-label={t('header.languageIs', { language })}
            aria-haspopup="menu"
            aria-expanded={languagesAnchor !== null}
            onClick={(e) => setLanguagesAnchor(e.currentTarget)}
          >
            <Icon name="globe" size={18} />
            {language}
            <Icon name="chev" size={16} />
          </button>
          <span className="nav-gap" />
          {loginAvailable && user === null && (
            <button
              type="button"
              className="btn btn-primary login-btn"
              onClick={logIn}
            >
              {t('action.logIn')}
            </button>
          )}
          {user !== null && <UserMenu user={user} />}
          <button
            type="button"
            id={menuButtonId}
            className="iconbtn burger"
            aria-label={t('header.menu')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? menuId : undefined}
            onClick={(e) => setMenuAnchor(e.currentTarget)}
          >
            <Icon name="menu" size={20} />
          </button>
          <Menu
            id={menuId}
            anchorEl={menuAnchor}
            open={menuOpen}
            onClose={closeMenu}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            slotProps={{ list: { 'aria-labelledby': menuButtonId } }}
          >
            <MenuItem component="a" href={homeHref} onClick={follow(goHome)}>
              {t('header.home')}
            </MenuItem>
            {contactEmail !== undefined && (
              <MenuItem
                component="a"
                href={contactHref}
                onClick={follow(goToContact)}
              >
                {t('header.contact')}
              </MenuItem>
            )}
            {githubUrl !== undefined && (
              <MenuItem
                component="a"
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={closeMenu}
                sx={{ gap: 1 }}
              >
                <Icon name="github" size={18} />
                GitHub
              </MenuItem>
            )}
            <MenuItem
              aria-haspopup="menu"
              onClick={() => {
                // From the same button: the list takes this menu's place.
                setLanguagesAnchor(menuAnchor);
                closeMenu();
              }}
              sx={{ gap: 1 }}
            >
              <Icon name="globe" size={18} />
              {language}
            </MenuItem>
          </Menu>
          <LanguageMenu
            anchor={languagesAnchor}
            onClose={() => setLanguagesAnchor(null)}
          />
        </nav>
      </div>
    </header>
  );
}
