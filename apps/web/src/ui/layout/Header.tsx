import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { type MouseEvent, useId, useState } from 'react';
import { t } from '../../i18n';
import { useLogIn } from '../dialogs/LoginDialog';
import { useAppInfo, useEngineState } from '../EngineContext';
import { Icon, Logo } from '../icons';
import { followLink, PAGE_PATHS, usePage } from '../page';
import { UserMenu } from './UserMenu';

const goHome = followLink('home');
const goToContact = followLink('contact');

/** What marks a nav link as the open page's. */
function markOpen(open: boolean) {
  return open ? ({ className: 'active', 'aria-current': 'page' } as const) : {};
}

/**
 * The page header. On desktop: Home, Contact, GitHub and Log in, or the
 * user's chip with Log out (UserMenu.tsx) once logged in. On mobile
 * (home.css hides the nav links and the demo label, and shows the menu
 * button): Log in or the chip, and a menu with Home, Contact and GitHub.
 * Contact shows only with a contact email, GitHub only with its URL.
 */
export function Header() {
  const logInAsAsked = useLogIn();
  const { demoLabel, githubUrl, contactEmail } = useAppInfo();
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const user = useEngineState((s) => s.user);
  const page = usePage();
  const menuId = useId();
  const menuButtonId = useId();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuOpen = menuAnchor !== null;
  const closeMenu = () => setMenuAnchor(null);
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
            href={PAGE_PATHS.home}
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
              title={demoLabel}
              style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {demoLabel}
            </span>
          )}
        </div>
        <nav>
          <a
            href={PAGE_PATHS.home}
            onClick={goHome}
            {...markOpen(page === 'home')}
          >
            {t('header.home')}
          </a>
          {contactEmail !== undefined && (
            <a
              href={PAGE_PATHS.contact}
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
            <MenuItem
              component="a"
              href={PAGE_PATHS.home}
              onClick={follow(goHome)}
            >
              {t('header.home')}
            </MenuItem>
            {contactEmail !== undefined && (
              <MenuItem
                component="a"
                href={PAGE_PATHS.contact}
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
          </Menu>
        </nav>
      </div>
    </header>
  );
}
