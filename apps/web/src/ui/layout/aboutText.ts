import type { IconName } from '../icons';

/*
 * What About says (About.tsx). The build puts it in llms.txt too
 * (site/files.ts).
 */

export const LEAD =
  "clipboard.now is an online clipboard: a quick way to move files, text, passwords and your clipboard between devices: yours, a colleague's on the same network, or anyone with a link. Everything is encrypted on your device before it leaves, so only the people you let in can read it.";

export const STEPS = [
  { title: 'Drop anything', text: "It's encrypted here, then uploaded." },
  {
    title: 'Choose who gets it',
    text: 'A nearby device, one of yours, or anyone with the code or link.',
  },
  {
    title: 'They open it on their device',
    text: 'Only they hold the key.',
  },
];

export interface Feature {
  icon: IconName;
  title: string;
  text: string;
  /** A sentence added only when login is available. */
  loginText?: string;
}

export const FEATURES: Feature[] = [
  {
    icon: 'lock',
    title: 'End-to-end encrypted',
    text: "Keys never leave your devices. The server only stores scrambled data it can't open.",
  },
  {
    icon: 'user',
    title: 'No account needed',
    text: 'Open the page and send.',
    loginText: 'Log in only if you want your own devices listed everywhere.',
  },
  {
    icon: 'code',
    title: 'Open source',
    text: 'Read the code, check our claims, or run your own copy on your own servers.',
  },
];
