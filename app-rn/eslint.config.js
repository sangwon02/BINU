// ESLint 9 flat config. Extends Expo's shared config and disables rules that
// conflict with Prettier (formatting is owned by Prettier, not ESLint).
const expoConfig = require('eslint-config-expo/flat');
const prettier = require('eslint-config-prettier');

module.exports = [
  ...[].concat(expoConfig),
  prettier,
  {
    ignores: ['dist/*', '.expo/*', 'node_modules/*', 'android/*', 'ios/*'],
  },
];
