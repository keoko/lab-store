const base = require('../../.eslintrc.js');

module.exports = {
  ...base,
  env: { node: true, es2022: true },
  parser: require.resolve('@babel/eslint-parser'),
  overrides: [{ files: ['browser-probe.mjs', 'billing-race-probe.mjs', 'place-order-tap-probe.mjs'], env: { browser: true } }],
  rules: {
    ...base.rules,
    'import/extensions': ['error', { js: 'always', mjs: 'always' }],
    'import/no-extraneous-dependencies': ['error', { devDependencies: true }],
    // The legacy resolver does not follow this package's subpath exports.
    'import/no-unresolved': ['error', { ignore: ['^@hegeldev/hegel/generators$'] }],
  },
};
