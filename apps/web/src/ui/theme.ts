import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/plus-jakarta-sans/800.css';
import { createTheme } from '@mui/material/styles';

/*
 * The MUI theme, built from the mockup's design tokens (design/home.html), so
 * the MUI parts (pop-ups, menus, tooltips) look like the rest of the page. The
 * font is bundled with the app: nothing loads from a font CDN.
 */

/** The design tokens: the same values as the `:root` variables in home.css. */
export const tokens = {
  deep: '#0b5d5b',
  brand: '#12a594',
  tint: '#e7f6f3',
  tint2: '#f3faf9',
  ink: '#0e2a2a',
  muted: '#4b5563',
  line: '#e3ecea',
  line2: '#9fd3cb',
  btnline: '#b9dcd7',
  deephover: '#094c4a',
  track: '#e5efed',
  warn: '#b45309',
  warnbg: '#fff4e5',
  danger: '#b42318',
} as const;

const fontFamily = "'Plus Jakarta Sans', sans-serif";

// From the mockup's styles: the page behind the white viewport, the pop-up
// overlay (.overlay), the menu's shadow (.menu) and a text button's hover
// border (.btn-text:hover).
const pageBackground = '#eef2f1';
const overlay = 'rgba(14, 42, 42, 0.35)';
const menuShadow = '0 10px 30px rgba(14, 42, 42, 0.12)';
const textHover = `inset 0 0 0 1.5px ${tokens.btnline}`;

export const theme = createTheme({
  palette: {
    primary: {
      main: tokens.deep,
      dark: tokens.deephover,
      light: tokens.tint,
      contrastText: '#fff',
    },
    secondary: { main: tokens.brand, contrastText: '#fff' },
    error: { main: tokens.danger },
    warning: { main: tokens.warn, light: tokens.warnbg },
    text: { primary: tokens.ink, secondary: tokens.muted },
    divider: tokens.line,
    background: { default: pageBackground, paper: '#fff' },
  },
  typography: {
    fontFamily,
    button: { fontWeight: 600, textTransform: 'none' },
  },
  shape: { borderRadius: 10 },
  components: {
    // Pop-ups look like the mockup's .overlay with a .paper inside.
    MuiDialog: {
      styleOverrides: {
        root: { '& .MuiBackdrop-root': { backgroundColor: overlay } },
        paper: {
          borderRadius: 24,
          border: `1px solid ${tokens.line}`,
          padding: 22,
          maxWidth: 440,
          width: '100%',
        },
      },
    },
    // Menus look like the mockup's .menu: a .paper of text buttons.
    MuiMenu: {
      styleOverrides: {
        paper: {
          borderRadius: 16,
          border: `1px solid ${tokens.line}`,
          boxShadow: menuShadow,
          minWidth: 200,
        },
        list: {
          padding: 8,
          // A menu's heading, as the mockup's `.menu .label` ("Invite Kiwi to").
          '& .label': {
            fontSize: 12,
            fontWeight: 700,
            color: tokens.muted,
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
            padding: '4px 12px',
          },
        },
      },
    },
    // Menu items are the mockup's .btn.btn-text.btn-sm: like every text
    // button, they show a border on hover (and on keyboard focus), no fill.
    MuiMenuItem: {
      styleOverrides: {
        root: {
          minHeight: 'auto',
          padding: '6px 12px',
          borderRadius: 8,
          color: tokens.deep,
          fontWeight: 600,
          fontSize: 13,
          lineHeight: 'normal',
          letterSpacing: 'normal',
          '&:hover': { backgroundColor: 'transparent', boxShadow: textHover },
          '&.Mui-focusVisible': {
            backgroundColor: 'transparent',
            boxShadow: textHover,
          },
          '&.Mui-disabled': { opacity: 0.45 },
        },
      },
    },
    // Tooltips look like the mockup's check code tip (.check[data-tip]).
    MuiTooltip: {
      styleOverrides: {
        tooltip: {
          backgroundColor: tokens.ink,
          color: '#fff',
          borderRadius: 8,
          padding: '8px 10px',
          fontSize: 12.5,
          fontWeight: 400,
          lineHeight: 1.4,
          maxWidth: 240,
        },
      },
    },
  },
});
