import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterConsoleErrors } from './console-policy.mjs';

const knownMessage = 'SyntaxError: Unexpected token \'b\', "below-product" is not valid JSON';

test('known enrichment error is ignored, including its stack trace', () => {
  assert.deepEqual(filterConsoleErrors([
    { level: 'error', args: [knownMessage] },
    { level: 'error', args: [`${knownMessage}\n    at JSON.parse (<anonymous>)`] },
  ]), []);
});

test('missing reCAPTCHA configuration is ignored without hiding other configuration failures', () => {
  assert.deepEqual(filterConsoleErrors([
    { level: 'error', args: ['Configuration could not be loaded.'] },
    { level: 'error', args: ['Configuration could not be loaded. Additional failure'] },
    { level: 'error', args: ['Configuration could not be loaded.', { status: 500 }] },
  ]), [
    { level: 'error', message: 'Configuration could not be loaded. Additional failure' },
    { level: 'error', message: 'Configuration could not be loaded. {"status":500}' },
  ]);
});

test('unexpected errors still fail alongside a known error', () => {
  const message = 'failed to load module for product-list-page URIError: URI malformed';
  assert.deepEqual(filterConsoleErrors([
    { level: 'error', args: [knownMessage] },
    { level: 'error', args: [message] },
    { level: 'warning', args: ['A warning'] },
  ]), [{ level: 'error', message }]);
});

test('allowlist does not hide similar errors or messages with additional arguments', () => {
  const otherSyntaxError = 'SyntaxError: Unexpected token \'b\', "below-products" is not valid JSON';
  assert.deepEqual(filterConsoleErrors([
    { level: 'error', args: [otherSyntaxError] },
    { level: 'error', args: [knownMessage, 'another failure'] },
    { level: 'error', args: ['Request failed', { status: 500 }] },
  ]), [
    { level: 'error', message: otherSyntaxError },
    { level: 'error', message: `${knownMessage} another failure` },
    { level: 'error', message: 'Request failed {"status":500}' },
  ]);
});
