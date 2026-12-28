import globals from 'globals';
import pluginJs from '@eslint/js';
import tsEslint from 'typescript-eslint';
import pluginReact from 'eslint-plugin-react';
import pluginReactHooks from 'eslint-plugin-react-hooks';
import prettierRecommended from 'eslint-plugin-prettier/recommended';
import pluginImport from 'eslint-plugin-import';

// A relative import with a script extension: './transport.js', '../App.tsx'.
// Assets ('./logo.svg', './data.json') keep their extension.
const relativeScriptExtension = /^(\.{1,2}\/.+)\.[cm]?[jt]sx?$/;

// Relative imports in TypeScript leave the extension out. TypeScript resolves
// them like a bundler (moduleResolution "Bundler" in tsconfig.base.json), and
// so do Vite and Vitest. Covers import, export ... from, import() and
// import('...') types. `eslint --fix` removes the extension.
const noRelativeImportExtension = {
  meta: {
    type: 'suggestion',
    fixable: 'code',
    schema: [],
    messages: {
      extension: "Leave the extension out of a relative import: '{{ fixed }}'.",
    },
  },
  create(context) {
    const check = (source) => {
      if (source?.type !== 'Literal' || typeof source.value !== 'string') {
        return;
      }
      const match = relativeScriptExtension.exec(source.value);
      if (!match) {
        return;
      }
      const fixed = match[1];
      context.report({
        node: source,
        messageId: 'extension',
        data: { fixed },
        // Keeps the quotes as they are.
        fix: (fixer) =>
          fixer.replaceTextRange(
            [source.range[0] + 1, source.range[1] - 1],
            fixed,
          ),
      });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.argument?.literal),
    };
  },
};

// Names and samples that read the same in every language.
const SAME_IN_EVERY_LANGUAGE = new Set([
  'clipboard',
  '.now',
  'clipboard.now',
  '© 2026 clipboard.now',
  'GitHub',
  'ABC-123',
]);
// Attributes a person reads or hears.
const READ_ATTRIBUTES = new Set([
  'alt',
  'aria-description',
  'aria-label',
  'data-tip',
  'label',
  'placeholder',
  'sub',
  'title',
]);
const isWords = (text) =>
  /\p{L}{2}/u.test(text) && !SAME_IN_EVERY_LANGUAGE.has(text.trim());
// "Couldn't copy this": wherever it is, a person will read it.
const isSentence = (text) => /^\p{Lu}[\p{Ll}'’]*\s+\p{L}/u.test(text);

// Every text a person can read or hear comes from the language files
// (apps/web/CLAUDE.md, "Languages"): never written into a component.
const noUntranslatedText = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      untranslated:
        "'{{ text }}' isn't translated: add it to src/i18n/locales and use t().",
    },
  },
  create(context) {
    const reported = new Set();
    const report = (node, text) => {
      if (!reported.has(node)) {
        reported.add(node);
        const shown = text.trim().replace(/\s+/g, ' ').slice(0, 60);
        context.report({
          node,
          messageId: 'untranslated',
          data: { text: shown },
        });
      }
    };
    // What an expression may come to, as far as its strings are written out.
    const checkShown = (node) => {
      switch (node?.type) {
        case 'Literal':
          if (typeof node.value === 'string' && isWords(node.value)) {
            report(node, node.value);
          }
          break;
        case 'TemplateLiteral':
          for (const part of node.quasis) {
            if (isWords(part.value.raw)) {
              report(part, part.value.raw);
            }
          }
          break;
        case 'ConditionalExpression':
          checkShown(node.consequent);
          checkShown(node.alternate);
          break;
        case 'LogicalExpression':
          checkShown(node.left);
          checkShown(node.right);
          break;
      }
    };
    const checkSentence = (node, text) => {
      const thrown = context.sourceCode
        .getAncestors(node)
        .some((a) => a.type === 'NewExpression' && a.callee.name === 'Error');
      if (!thrown && isSentence(text)) {
        report(node, text);
      }
    };
    return {
      JSXText: (node) => isWords(node.value) && report(node, node.value),
      JSXAttribute(node) {
        if (READ_ATTRIBUTES.has(node.name.name)) {
          const { value } = node;
          checkShown(
            value?.type === 'JSXExpressionContainer' ? value.expression : value,
          );
        }
      },
      ':matches(JSXElement, JSXFragment) > JSXExpressionContainer': (node) =>
        checkShown(node.expression),
      Literal: (node) =>
        typeof node.value === 'string' && checkSentence(node, node.value),
      TemplateElement: (node) => checkSentence(node, node.value.raw),
    };
  },
};

const localPlugin = {
  rules: {
    'no-relative-import-extension': noRelativeImportExtension,
    'no-untranslated-text': noUntranslatedText,
  },
};

// Import patterns that keep the web app's mock backend out of its other code.
// They match relative paths too (../mock/index, ./mock/x).
const mockImportPatterns = [
  {
    group: ['**/mock', '**/mock/**'],
    message:
      'The mock backend is loaded only by a dynamic import() in src/bootstrap.ts.',
  },
];

// Import patterns that keep Firebase in the one module that uses it,
// src/platform/firebaseLogin.ts, which src/bootstrap.ts loads by a dynamic
// import() only when login is configured: a build without login has none.
const firebaseImportPatterns = [
  {
    group: ['firebase', 'firebase/*', '@firebase/*'],
    message:
      'Only src/platform/firebaseLogin.ts may import Firebase: src/bootstrap.ts loads it by a dynamic import().',
  },
];
// The Firebase login itself: app code reaches it only through that import().
const firebaseLoginImportPatterns = [
  {
    group: ['**/firebaseLogin'],
    message:
      'The Firebase login is loaded only by a dynamic import() in src/bootstrap.ts.',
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
  // and is reached only through a dynamic import() in src/bootstrap.ts, so a
  // real build never bundles it. No other file outside src/mock may import
  // it, statically or dynamically. The Firebase login is kept the same way.
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/mock/**'],
    rules: {
      // Covers static imports only. bootstrap.ts passes because it uses
      // import(), which this rule does not see.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...mockImportPatterns,
            ...firebaseImportPatterns,
            ...firebaseLoginImportPatterns,
          ],
        },
      ],
    },
  },
  // Tests may import the Firebase login (over a fake Firebase), never Firebase.
  {
    files: ['apps/web/src/**/*.test.{ts,tsx}'],
    ignores: ['apps/web/src/mock/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [...mockImportPatterns, ...firebaseImportPatterns] },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/mock/**', 'apps/web/src/bootstrap.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: String.raw`ImportExpression[source.value=/(^|\/)mock(\/|$)/]`,
          message: 'Only src/bootstrap.ts may import() the mock backend.',
        },
        {
          selector: String.raw`ImportExpression[source.value=/(^|\/)firebaseLogin$/]`,
          message: 'Only src/bootstrap.ts may import() the Firebase login.',
        },
        {
          selector: String.raw`ImportExpression[source.value=/^@?firebase(\/|$)/]`,
          message:
            'Only src/platform/firebaseLogin.ts may import Firebase, and statically.',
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
          patterns: [
            ...mockImportPatterns,
            ...uiImportPatterns,
            ...firebaseImportPatterns,
            ...firebaseLoginImportPatterns,
          ],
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
            ...firebaseImportPatterns,
          ],
        },
      ],
    },
  },
  // The Firebase login is the one module that imports Firebase.
  {
    files: ['apps/web/src/platform/firebaseLogin.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: mockImportPatterns }],
    },
  },
  // TypeScript only: Node runs .js and .mjs files (this config among them) as
  // they are, and it needs the extension. So do the .ts scripts that Node runs
  // directly (e.g. packages/crypto/scripts).
  {
    files: ['**/*.{ts,tsx}'],
    ignores: ['**/scripts/**'],
    plugins: { local: localPlugin },
    rules: {
      'local/no-relative-import-extension': 'error',
    },
  },
  {
    files: ['apps/web/src/ui/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/testing/**'],
    plugins: { local: localPlugin },
    rules: {
      'local/no-untranslated-text': 'error',
    },
  },
  {
    plugins: { import: pluginImport },
    rules: {
      // Braces on every if, else and loop body. Keep it after
      // prettierRecommended, which turns `curly` off.
      curly: ['error', 'all'],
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
