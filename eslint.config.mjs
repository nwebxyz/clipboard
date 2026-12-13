import globals from 'globals';
import pluginJs from '@eslint/js';
import tsEslint from 'typescript-eslint';
import pluginReact from 'eslint-plugin-react';
import pluginReactHooks from 'eslint-plugin-react-hooks';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import pluginImport from 'eslint-plugin-import';

// Import patterns that keep the web app's mock backend out of its other code.
// They match relative paths too (../mock/index.js, ./mock/x.js).
const mockImportPatterns = [
  {
    group: ['**/mock', '**/mock/**'],
    message:
      'The mock backend is loaded only by a dynamic import() in src/main.tsx or src/bootstrap.ts.',
  },
];

// Import patterns that keep src/client UI-free.
const uiImportPatterns = [
  {
    group: ['react', 'react/*', 'react-dom', 'react-dom/*'],
    message: 'src/client is UI-free: it may not import React.',
  },
  {
    group: ['@mui/*'],
    message: 'src/client is UI-free: it may not import MUI.',
  },
];

export default [
  {
    ignores: [
      '**/dist/**',
      '**/build/**',
      '**/src/gen/**',
      '.yarn/**',
      '**/.turbo/**',
      'docs/superpowers/**',
      '.superpowers/**',
    ],
  },
  { files: ['**/*.{js,mjs,cjs,ts,jsx,tsx}'] },
  { languageOptions: { globals: { ...globals.browser, ...globals.node } } },
  pluginJs.configs.recommended,
  ...tsEslint.configs.recommended,
  prettierRecommended,
  // React rules apply to the apps only (web, mobile).
  ...[
    pluginReact.configs.flat.recommended,
    pluginReact.configs.flat['jsx-runtime'],
    {
      plugins: { 'react-hooks': pluginReactHooks },
      settings: { react: { version: 'detect' } },
      rules: {
        'react-hooks/rules-of-hooks': 'error',
        'react-hooks/exhaustive-deps': 'warn',
      },
    },
  ].map((config) => ({ ...config, files: ['apps/**/*.{js,jsx,ts,tsx}'] })),
  // The crypto, protocol and config packages run in the browser as well as in
  // Node, so their source (tests excepted) uses web platform APIs only.
  {
    files: [
      'packages/crypto/src/**',
      'packages/protocol/src/**',
      'packages/config/src/**',
    ],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['node:*'],
              message: 'Package source must run in a browser: no Node APIs.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'Buffer',
          message: 'Use Uint8Array: Buffer is Node only.',
        },
        {
          name: 'process',
          message: 'Package source must not read process: it is Node only.',
        },
      ],
    },
  },
  // Web app boundaries. The in-browser mock backend lives in apps/web/src/mock
  // and is reached only through a dynamic import() in src/main.tsx and its
  // helper src/bootstrap.ts, so a real build never bundles it. No other file
  // outside src/mock may import it, statically or dynamically.
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/mock/**'],
    rules: {
      // Covers static imports only. main.tsx and bootstrap.ts pass because
      // they use import(), which this rule does not see.
      'no-restricted-imports': ['error', { patterns: mockImportPatterns }],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: [
      'apps/web/src/mock/**',
      'apps/web/src/main.tsx',
      'apps/web/src/bootstrap.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: String.raw`ImportExpression[source.value=/(^|\/)mock(\/|$)/]`,
          message:
            'Only src/main.tsx and src/bootstrap.ts may import() the mock backend.',
        },
      ],
    },
  },
  // The engine in src/client is plain TypeScript: no UI library and no browser
  // globals, so it runs in node and behind any UI. A later `no-restricted-imports`
  // replaces an earlier one for the same file (flat config does not merge rule
  // options), so this entry repeats the mock patterns.
  {
    files: ['apps/web/src/client/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [...mockImportPatterns, ...uiImportPatterns],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...['window', 'document', 'navigator', 'localStorage'].map((name) => ({
          name,
          message:
            'src/client may not touch browser globals: take what it needs as a dependency (see src/platform).',
        })),
      ],
    },
  },
  // Engine tests drive real engines against the mock through the test world,
  // so they alone may import src/mock/testing. The rest of src/mock stays out
  // of their reach, and they stay UI-free like the engine.
  {
    files: ['apps/web/src/client/**/*.test.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: String.raw`(^|/)mock(/(?!testing/)|$)`,
              message:
                'Engine tests may reach the mock only through src/mock/testing.',
            },
            ...uiImportPatterns,
          ],
        },
      ],
    },
  },
  {
    plugins: { import: pluginImport },
    rules: {
      'import/no-duplicates': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
        },
      ],
    },
  },
];
