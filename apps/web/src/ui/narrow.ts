import useMediaQuery from '@mui/material/useMediaQuery';

/**
 * Whether the window is a phone's width: what home.css's `@container
 * (max-width: 760px)` styles are for, for what CSS can't change, such as
 * what a tap does. False where the browser can't tell.
 */
export function useNarrow(): boolean {
  return useMediaQuery('(max-width: 760px)');
}
