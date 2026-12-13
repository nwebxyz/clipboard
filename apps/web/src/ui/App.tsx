import './styles/home.css';
import { ThemeProvider } from '@mui/material/styles';
import { About } from './layout/About.js';
import { Faq } from './layout/Faq.js';
import { Footer } from './layout/Footer.js';
import { Header } from './layout/Header.js';
import { Hero } from './layout/Hero.js';
import { theme } from './theme.js';

/**
 * The home page, the app's only page. It renders inside an EngineProvider.
 * `.viewport` is the container its narrow (mobile) layout queries.
 */
export function App() {
  return (
    <ThemeProvider theme={theme}>
      <div className="viewport">
        <Header />
        <main id="home">
          <div className="wrap">
            <Hero />
          </div>
          <About />
          <Faq />
        </main>
        <Footer />
      </div>
    </ThemeProvider>
  );
}
