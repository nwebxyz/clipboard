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
