import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { readApiUrlEnv, readConfig } from './src/config.js';

// The env files live at the repo root, next to .env.sample.
const envDir = '../..';

export default defineConfig(({ command, mode }) => {
  // Fail a bad build here, before anything is bundled. The app reads the same
  // values again at runtime through import.meta.env.
  const env = loadEnv(mode, envDir, 'VITE_');
  readConfig(env, command === 'build' ? 'build' : 'dev');
  return {
    envDir,
    // VITE_API_URL as readConfig reads it (trimmed): the demo's check in
    // src/bootstrap.ts compares it as it is, so the build leaves the demo out
    // exactly when the page wouldn't run it.
    define: {
      'import.meta.env.VITE_API_URL': JSON.stringify(
        readApiUrlEnv(env.VITE_API_URL),
      ),
    },
    plugins: [react()],
    test: { environment: 'node' },
  };
});
