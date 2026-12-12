import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

// A placeholder until the app shell arrives.
createRoot(rootElement).render(
  <StrictMode>
    <p>clipboard.now</p>
  </StrictMode>,
);
