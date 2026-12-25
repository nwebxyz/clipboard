import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { sitePages } from './site/plugin';
import { authWarning, readApiUrlEnv, readConfig } from './src/config';

// The env files live at the repo root, next to .env.sample.
const envDir = '../..';

export default defineConfig(({ command, mode }) => {
  // Fail a bad build here, before anything is bundled. The app reads the same
  // values again at runtime through import.meta.env.
  const env = loadEnv(mode, envDir, 'VITE_');
  const config = readConfig(env, command === 'build' ? 'build' : 'dev');
  // Login asked for without every value it needs: said here, and again in
  // the page's console (src/bootstrap.ts).
  const warning = authWarning(config.auth);
  if (warning !== undefined) {
    console.warn(warning);
  }
  return {
    envDir,
    define: {
      // VITE_API_URL as readConfig reads it (trimmed): the demo's check in
      // src/bootstrap.ts compares it as it is, so the build leaves the demo
      // out exactly when the page wouldn't run it.
      'import.meta.env.VITE_API_URL': JSON.stringify(
        readApiUrlEnv(env.VITE_API_URL),
      ),
      // The login as readConfig decides it: firebase only with every
      // VITE_FIREBASE_* value. src/bootstrap.ts loads the Firebase login
      // only then, so a build without it has no Firebase code. A name of its
      // own: VITE_AUTH_PROVIDER stays as set, for the page's own readConfig.
      'import.meta.env.BUILT_WITH_LOGIN': JSON.stringify(config.auth.provider),
    },
    plugins: [react(), sitePages(config)],
    test: { environment: 'node' },
  };
});
