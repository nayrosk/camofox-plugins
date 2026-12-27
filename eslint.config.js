import js from '@eslint/js';
import jsdoc from 'eslint-plugin-jsdoc';
import globals from 'globals';

export default [
  js.configs.recommended,
  {
    files: ['**/*.js'],
    plugins: { jsdoc },
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    rules: {
      eqeqeq: 'error',
      'max-params': ['error', 5],
      'no-console': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
  {
    files: ['plugins/**/*.js'],
    ignores: ['**/*.test.js'],
    rules: {
      'jsdoc/require-jsdoc': ['error', { require: { FunctionDeclaration: true, ClassDeclaration: true } }],
    },
  },
  {
    files: ['**/*.test.js'],
    languageOptions: { globals: globals.jest },
  },
];
