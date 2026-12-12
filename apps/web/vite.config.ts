import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { readConfig } from './src/config.js';

// The env files live at the repo root, next to .env.sample.
const envDir = '../..';

export default defineConfig(({ command, mode }) => {
  // Fail a bad build here, before anything is bundled. The app reads the same
  // values again at runtime through import.meta.env.
  readConfig(
    loadEnv(mode, envDir, 'VITE_'),
    command === 'build' ? 'build' : 'dev',
  );
  return {
    envDir,
    plugins: [react()],
    test: { environment: 'node' },
  };
});
