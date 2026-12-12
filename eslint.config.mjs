import globals from 'globals';
import pluginJs from '@eslint/js';
import tsEslint from 'typescript-eslint';
import pluginReact from 'eslint-plugin-react';
import pluginReactHooks from 'eslint-plugin-react-hooks';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import pluginImport from 'eslint-plugin-import';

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
  // The crypto and protocol packages run in the browser as well as in Node, so
  // their source (tests excepted) uses web platform APIs only.
  {
    files: ['packages/crypto/src/**', 'packages/protocol/src/**'],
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
