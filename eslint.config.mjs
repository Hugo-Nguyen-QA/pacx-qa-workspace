import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'lib/web/vendor/**',
      'node_modules/**',
      'coverage/**',
      'state/**',
      'logs/**',
      'projects/**',
      'test/fake-authbot/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['bot.ts', 'lib/**/*.ts', 'tools/**/*.ts', 'test/**/*.ts'],
    ignores: ['lib/web-src/**'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-control-regex': 'off',
      'no-useless-escape': 'warn',
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['lib/web-src/**/*.ts'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, THREE: 'readonly' } },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' }],
      'no-var': 'off',
      'no-empty': ['warn', { allowEmptyCatch: true }],
      'no-control-regex': 'off',
      'no-useless-escape': 'warn',
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['lib/web-src/office3d.ts'],
    languageOptions: { sourceType: 'module' },
  }
);
