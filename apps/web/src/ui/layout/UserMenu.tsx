import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { useId, useState } from 'react';
import type { LoginUser } from '../../client/login';
import { useLogout } from '../dialogs/LogoutDialog';

/*
 * The logged-in user's chip in the header (the mockup's `.user-chip`): the
 * initial and the name, cut short where there's no room for it (home.css).
 * It opens a menu with Log out.
 */

export function UserMenu({ user }: { user: LoginUser }) {
  const logout = useLogout();
  const menuId = useId();
  const buttonId = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const open = anchor !== null;
  const close = () => setAnchor(null);
  return (
    <>
      <button
        type="button"
        id={buttonId}
        className="user-chip pill"
        style={{ padding: '6px 12px 6px 6px', border: 0 }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        <span className="dot" aria-hidden="true">
          {[...user.name][0]?.toUpperCase()}
        </span>
        <span className="user-name">{user.name}</span>
      </button>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={open}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ list: { 'aria-labelledby': buttonId } }}
      >
        <MenuItem
          onClick={() => {
            close();
            logout.start();
          }}
        >
          Log out
        </MenuItem>
      </Menu>
      {logout.dialog}
    </>
  );
}
