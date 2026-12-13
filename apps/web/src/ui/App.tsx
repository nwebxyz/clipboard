import './styles/home.css';
import { ThemeProvider } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Clipboards } from './cards/Clipboards.js';
import { ConnectionNotice } from './ConnectionNotice.js';
import { OneClipboardProvider } from './dialogs/OneClipboardProvider.js';
import { Devices } from './devices/Devices.js';
import { DropZonesProvider } from './dropZones.js';
import { About } from './layout/About.js';
import { Faq } from './layout/Faq.js';
import { Footer } from './layout/Footer.js';
import { Header } from './layout/Header.js';
import { Hero } from './layout/Hero.js';
import { CodeLink } from './start/CodeLink.js';
import { ReceiveProvider } from './start/Receive.js';
import { StartArea } from './start/StartArea.js';
import { theme } from './theme.js';

/**
 * What every part of the page shares, inside an EngineProvider: the theme,
 * the one-clipboard pop-up (`useOneClipboard`), Receive's field
 * (`useJoinWithCode`, for a `/#CODE` link) and the drop zones' shared state
 * (`useDraggedOver`, `useAddToClipboard`).
 */
export function AppProviders({ children }: { children?: ReactNode }) {
  return (
    <ThemeProvider theme={theme}>
      <OneClipboardProvider>
        <ReceiveProvider>
          <DropZonesProvider>{children}</DropZonesProvider>
        </ReceiveProvider>
      </OneClipboardProvider>
    </ThemeProvider>
  );
}

/**
 * The home page, the app's only page. It renders inside an EngineProvider.
 * `.viewport` is the container its narrow (mobile) layout queries. A
 * `/#CODE` link joins its code (`CodeLink`).
 */
export function App() {
  return (
    <AppProviders>
      <div className="viewport">
        <Header />
        <main id="home">
          <div className="wrap">
            <Hero />
            <StartArea />
            <ConnectionNotice />
            <Clipboards />
            <Devices />
          </div>
          <About />
          <Faq />
        </main>
        <Footer />
      </div>
      <CodeLink />
    </AppProviders>
  );
}
