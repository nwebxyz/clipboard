import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { type MouseEvent, useId, useState } from 'react';
import { useAppInfo, useEngine, useEngineState } from '../EngineContext.js';
import { Icon, Logo } from '../icons.js';

/**
 * Home is this page, and reloading it would end this tab's clipboards: a
 * plain click goes back to the top instead. A click that opens a new tab or
 * window still does.
 */
function goHome(e: MouseEvent<HTMLElement>) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
    return;
  }
  e.preventDefault();
  window.scrollTo({ top: 0 });
}

/**
 * The page header. On desktop: Home, Contact, GitHub and Log in. On mobile
 * (home.css hides the nav links and shows the menu button): a menu with Home
 * and Contact only. Contact and GitHub show only when configured.
 */
export function Header() {
  const engine = useEngine();
  const { demoLabel, githubUrl, contactEmail } = useAppInfo();
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const user = useEngineState((s) => s.user);
  const menuId = useId();
  const menuButtonId = useId();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const menuOpen = menuAnchor !== null;
  const closeMenu = () => setMenuAnchor(null);
  const contactHref =
    contactEmail === undefined ? undefined : `mailto:${contactEmail}`;

  const logIn = () => {
    // A login that doesn't finish (its pop-up closed) leaves the page as it
    // was: there is nothing to show.
    engine.login().catch(() => {});
  };

  return (
    <header>
      <div className="wrap">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            minWidth: 0,
          }}
        >
          <a
            className="logo"
            href="/"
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
              className="chip"
              title={demoLabel}
              style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {demoLabel}
            </span>
          )}
        </div>
        <nav>
          <a href="/" className="active" aria-current="page" onClick={goHome}>
            Home
          </a>
          {contactHref !== undefined && <a href={contactHref}>Contact</a>}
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
          <span style={{ width: 8 }} />
          {loginAvailable && user === null && (
            <button
              type="button"
              className="btn btn-primary login-btn"
              onClick={logIn}
            >
              Log in
            </button>
          )}
          {user !== null && (
            <span
              className="user-chip pill"
              style={{ padding: '6px 12px 6px 6px' }}
            >
              <span className="dot" aria-hidden="true">
                {[...user.name][0]?.toUpperCase()}
              </span>
              {user.name}
            </span>
          )}
          <button
            type="button"
            id={menuButtonId}
            className="iconbtn burger"
            aria-label="Menu"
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
              href="/"
              onClick={(e: MouseEvent<HTMLElement>) => {
                goHome(e);
                closeMenu();
              }}
            >
              Home
            </MenuItem>
            {contactHref !== undefined && (
              <MenuItem component="a" href={contactHref} onClick={closeMenu}>
                Contact
              </MenuItem>
            )}
          </Menu>
        </nav>
      </div>
    </header>
  );
}
