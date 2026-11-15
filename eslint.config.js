// ESLint 9 flat config: recommended rules; style-only noise is a warning, real mistakes are errors.
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['lib/web/vendor/**', 'node_modules/**', 'coverage/**', 'state/**', 'logs/**', 'test/fake-authbot/**'] },
  js.configs.recommended,
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node } },
    rules: {
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-control-regex': 'off',
      'no-useless-escape': 'warn',
    },
  },
  {
    // browser scripts of the dashboard
    files: ['lib/web/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, THREE: 'readonly' } },
  },
  { files: ['lib/web/office3d.js'], languageOptions: { sourceType: 'module' } },
];
