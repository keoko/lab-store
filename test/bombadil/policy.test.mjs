import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertSandboxConfig, cartIsConsistent, isAllowedUrl, parseOptions,
} from './policy.mjs';

test('pilot rejects consequential routes, external origins and credentials', () => {
  [
    'http://localhost:3000/checkout',
    'http://localhost:3000/customer/create',
    'http://localhost:3000/search/orders',
    'https://example.com/search',
    'http://user:password@localhost:3000/cart',
    'http://localhost:3000/products/unknown/sku',
  ].forEach((url) => {
    assert.equal(isAllowedUrl(new URL(url)), false, url);
    assert.throws(() => parseOptions(['--url', url]));
  });
  assert.equal(isAllowedUrl(new URL('http://localhost:3000/search?filter=color%3A100%25')), true);
});

test('cart mutations require the exact configured sandbox', () => {
  const config = (endpoint) => ({ public: { default: { 'commerce-endpoint': endpoint } } });
  const approved = config('https://na1-sandbox.api.commerce.adobe.com/approved/graphql');
  assert.doesNotThrow(() => assertSandboxConfig(approved, approved));
  assert.throws(() => assertSandboxConfig(config('https://na1-sandbox.api.commerce.adobe.com/other/graphql'), approved));
  const production = config('https://na1.api.commerce.adobe.com/approved/graphql');
  assert.throws(() => assertSandboxConfig(production, production));
  assert.throws(() => assertSandboxConfig({}, approved));
});

test('pilot requires explicit mutation opt-in and rejects unbounded or unknown arguments', () => {
  assert.equal(parseOptions([]).allowCart, false);
  assert.equal(parseOptions(['--allow-cart']).allowCart, true);
  assert.equal(new URL(parseOptions(['--allow-cart']).url).pathname, '/products/youth-tee/ADB150');
  [
    ['--time-limit', '6m'], ['--time-limit', '0s'], ['--time-limit', 'forever'],
    ['--width', '0'], ['--url'], ['--no-sandbox'], ['--header', 'Authorization=secret'],
  ].forEach((args) => assert.throws(() => parseOptions(args)));
});

test('cart invariant detects corrupt quantities and duplicate item identities', () => {
  const cart = { totalQuantity: 3, items: [{ uid: 'a', quantity: 1 }, { uid: 'b', quantity: 2 }] };
  assert.equal(cartIsConsistent(null), true);
  assert.equal(cartIsConsistent({ totalQuantity: 0, items: [] }), true);
  assert.equal(cartIsConsistent(cart), true);
  assert.equal(cartIsConsistent({ ...cart, totalQuantity: 2 }), false);
  assert.equal(cartIsConsistent({ totalQuantity: 0, items: [{ uid: 'a', quantity: 0 }] }), false);
  assert.equal(cartIsConsistent({
    totalQuantity: 2,
    items: [
      { uid: 'a', quantity: 1 }, { uid: 'a', quantity: 1 },
    ],
  }), false);
  assert.equal(cartIsConsistent({ totalQuantity: 1, items: 'broken' }), false);
  assert.equal(cartIsConsistent({ totalQuantity: 1, items: [null] }), false);
});

test('cart scope starts on cart and rejects PDP, search and nested cart routes', () => {
  assert.equal(new URL(parseOptions(['--scope', 'cart']).url).pathname, '/cart');
  assert.equal(new URL(parseOptions(['--scope', 'cart', '--allow-cart']).url).pathname, '/cart');
  assert.equal(isAllowedUrl(new URL('http://localhost:3000/cart?test=1'), 'cart'), true);
  [
    '/search?q=tee', '/products/youth-tee/ADB150', '/cart/checkout',
  ].forEach((path) => {
    const url = `http://localhost:3000${path}`;
    assert.equal(isAllowedUrl(new URL(url), 'cart'), false);
    assert.throws(() => parseOptions(['--scope', 'cart', '--url', url]));
  });
  assert.throws(() => parseOptions(['--scope', 'checkout']));
});
