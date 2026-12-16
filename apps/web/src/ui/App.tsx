import './styles/home.css';
import { ThemeProvider } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { Clipboards } from './cards/Clipboards';
import { ConnectionNotice, LoginRefusedNotice } from './ConnectionNotice';
import { LoginDialogProvider } from './dialogs/LoginDialog';
import { OneClipboardProvider } from './dialogs/OneClipboardProvider';
import { Devices } from './devices/Devices';
import { DropZonesProvider } from './dropZones';
import { About } from './layout/About';
import { Faq } from './layout/Faq';
import { Footer } from './layout/Footer';
import { Header } from './layout/Header';
import { Hero } from './layout/Hero';
import { CodeLink } from './start/CodeLink';
import { ReceiveProvider } from './start/Receive';
import { StartArea } from './start/StartArea';
import { theme } from './theme';

/**
 * What every part of the page shares, inside an EngineProvider: the theme,
 * logging in (`useLogIn`, and its pop-up), the one-clipboard pop-up
 * (`useOneClipboard`), Receive's field
 * (`useJoinWithCode`, for a `/#CODE` link) and the drop zones' shared state
 * (`useDraggedOver`, `useAddToClipboard`).
 */
export function AppProviders({ children }: { children?: ReactNode }) {
  return (
    <ThemeProvider theme={theme}>
      <LoginDialogProvider>
        <OneClipboardProvider>
          <ReceiveProvider>
            <DropZonesProvider>{children}</DropZonesProvider>
          </ReceiveProvider>
        </OneClipboardProvider>
      </LoginDialogProvider>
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
            <LoginRefusedNotice />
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
