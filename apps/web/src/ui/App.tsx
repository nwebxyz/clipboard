import './styles/home.css';
import { ThemeProvider } from '@mui/material/styles';
import type { ReactNode } from 'react';
import { OneClipboardProvider } from './dialogs/OneClipboardProvider.js';
import { About } from './layout/About.js';
import { Faq } from './layout/Faq.js';
import { Footer } from './layout/Footer.js';
import { Header } from './layout/Header.js';
import { Hero } from './layout/Hero.js';
import { ReceiveProvider } from './start/Receive.js';
import { StartArea } from './start/StartArea.js';
import { theme } from './theme.js';

/**
 * What every part of the page shares, inside an EngineProvider: the theme,
 * the one-clipboard pop-up (`useOneClipboard`) and Receive's field
 * (`useJoinWithCode`, for a `/#CODE` link).
 */
export function AppProviders({ children }: { children?: ReactNode }) {
  return (
    <ThemeProvider theme={theme}>
      <OneClipboardProvider>
        <ReceiveProvider>{children}</ReceiveProvider>
      </OneClipboardProvider>
    </ThemeProvider>
  );
}

/**
 * The home page, the app's only page. It renders inside an EngineProvider.
 * `.viewport` is the container its narrow (mobile) layout queries.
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
          </div>
          <About />
          <Faq />
        </main>
        <Footer />
      </div>
    </AppProviders>
  );
}
