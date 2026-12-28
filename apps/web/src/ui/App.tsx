import './styles/home.css';
import { ThemeProvider } from '@mui/material/styles';
import { Activity, type ReactNode } from 'react';
import { useLanguage } from '../i18n';
import { Clipboards } from './cards/Clipboards';
import { ConnectionNotice, LoginRefusedNotice } from './ConnectionNotice';
import { ContactPage } from './contact/ContactPage';
import { LoginDialogProvider } from './dialogs/LoginDialog';
import { OneClipboardProvider } from './dialogs/OneClipboardProvider';
import { Devices } from './devices/Devices';
import { DropZonesProvider } from './dropZones';
import { About } from './layout/About';
import { Faq } from './layout/Faq';
import { Footer } from './layout/Footer';
import { Header } from './layout/Header';
import { Hero } from './layout/Hero';
import { usePage, usePageMeta } from './page';
import { CodeLink } from './start/CodeLink';
import { ReceiveProvider } from './start/Receive';
import { StartArea } from './start/StartArea';
import { theme } from './theme';
import { useWaitingTitle } from './title';

/**
 * What every part of the page shares, inside an EngineProvider: the theme,
 * logging in (`useLogIn`, and its pop-up), the one-clipboard pop-up
 * (`useOneClipboard`), Receive's field
 * (`useReceive`, for a `/#CODE` link too) and the drop zones' shared state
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

/** The home page. A `/#CODE` link joins its code (`CodeLink`). */
function HomePage() {
  return (
    <>
      <main id="home">
        <div className="wrap">
          <div className="start-top">
            <Hero />
            <StartArea />
          </div>
          <ConnectionNotice />
          <LoginRefusedNotice />
          <Clipboards />
          <Devices />
        </div>
        <About />
        <Faq />
      </main>
      <CodeLink />
    </>
  );
}

/**
 * The app, inside an EngineProvider: the page at this tab's address
 * (`usePage`), between the header and the footer. `.viewport` is the
 * container its narrow (mobile) layout queries.
 *
 * The home page stays, hidden, while another is open: its cards are as they
 * were on the way back. Hidden, its effects are off, so it takes no paste
 * or drop.
 */
export function App() {
  // Its language changed: everything on the page is drawn again.
  useLanguage();
  const page = usePage();
  usePageMeta(page, useWaitingTitle());
  return (
    <AppProviders>
      <div className="viewport">
        <Header />
        <Activity mode={page === 'home' ? 'visible' : 'hidden'}>
          <HomePage />
        </Activity>
        {page === 'contact' && <ContactPage />}
        <Footer />
      </div>
    </AppProviders>
  );
}
