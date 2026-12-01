import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { compareAddToShown, compareCacheToBackend } from './pdp-cart-policy.mjs';
import { parseOptions } from './policy.mjs';

const line = (uid, color, size, quantity, price = 20) => ({
  uid,
  quantity,
  product: { sku: 'BOMBADIL-TEE' },
  prices: { price: { value: price } },
  configurable_options: [
    { option_label: 'Color', value_label: color },
    { option_label: 'Size', value_label: size },
  ],
  configured_variant: { sku: `BOMBADIL-TEE-${color}-${size}` },
});
const cart = (...items) => ({
  total_quantity: items.reduce((sum, item) => sum + item.quantity, 0),
  itemsV2: { items },
});
const shown = (overrides = {}) => ({
  options: { Color: 'Red', Size: 'M' },
  unavailable: false,
  quantity: 2,
  price: 20,
  buttonDisabled: false,
  ...overrides,
});

test('an add must change exactly the shown variant by the shown quantity at the shown price', () => {
  const before = cart(line('a', 'Red', 'M', 1));
  assert.deepEqual(compareAddToShown(shown(), before, cart(line('a', 'Red', 'M', 3))), []);
  assert.deepEqual(compareAddToShown(shown(), null, cart(line('a', 'Red', 'M', 2))), []);
  assert.deepEqual(
    compareAddToShown(shown(), before, cart(line('a', 'Red', 'M', 1), line('b', 'Red', 'S', 2))),
    ['options'],
  );
  assert.deepEqual(compareAddToShown(shown(), before, cart(line('a', 'Red', 'M', 2))), ['quantity', 'totalQuantity']);
  assert.deepEqual(compareAddToShown(shown(), before, cart(line('a', 'Red', 'M', 3, 25))), ['price']);
  assert.deepEqual(compareAddToShown(shown(), before, before), ['nothingAdded']);
  assert.deepEqual(
    compareAddToShown(shown(), before, cart(line('a', 'Red', 'M', 2), line('b', 'Red', 'S', 1))),
    ['multipleLinesChanged'],
  );
});

test('a disabled button or rejected add must leave the cart unchanged', () => {
  const before = cart(line('a', 'Red', 'M', 1));
  const grown = cart(line('a', 'Red', 'M', 3));
  assert.deepEqual(compareAddToShown(shown({ buttonDisabled: true }), before, before), []);
  assert.deepEqual(compareAddToShown(shown(), before, before, { alert: 'Error' }), []);
  assert.deepEqual(compareAddToShown(shown(), before, grown, { alert: 'Error' }), ['unexpectedChange']);
  assert.deepEqual(compareAddToShown(shown({ buttonDisabled: true }), before, cart()), ['removedLines']);
});

test('the out-of-stock variant must never reach the cart', () => {
  const blueL = shown({ options: { Color: 'Blue', Size: 'L' }, quantity: 1 });
  assert.deepEqual(
    compareAddToShown(blueL, null, cart(line('a', 'Blue', 'L', 1))),
    ['outOfStockInCart'],
  );
});

test('an injected failure must alert the shopper; a lost response may still have added', () => {
  const before = cart(line('a', 'Red', 'M', 1));
  const added = cart(line('a', 'Red', 'M', 3));
  ['fail', 'offline'].forEach((fault) => {
    assert.deepEqual(compareAddToShown(shown(), before, before, { alert: 'Error', fault }), []);
    assert.deepEqual(compareAddToShown(shown(), before, added, { alert: 'Error', fault }), ['unexpectedChange']);
    assert.deepEqual(compareAddToShown(shown(), before, before, { fault }), ['silentFailure', 'nothingAdded']);
  });
  const lost = { alert: 'Error', fault: 'lostResponse' };
  assert.deepEqual(compareAddToShown(shown(), before, before, lost), []);
  assert.deepEqual(compareAddToShown(shown(), before, added, lost), []);
  assert.deepEqual(compareAddToShown(shown(), before, cart(line('a', 'Red', 'M', 2)), lost), ['quantity', 'totalQuantity']);
  assert.deepEqual(compareAddToShown(shown(), before, added, { fault: 'delay' }), []);
});

test('the cart cache must hold the backend variants, quantities and total', () => {
  const backend = cart(line('a', 'Red', 'M', 2), line('b', 'Red', 'S', 1));
  const cache = (items, totalQuantity) => ({
    totalQuantity, items: items.map(([sku, quantity]) => ({ sku, quantity })),
  });
  assert.deepEqual(compareCacheToBackend(
    cache([['BOMBADIL-TEE-Red-S', 1], ['BOMBADIL-TEE-Red-M', 2]], 3),
    backend,
  ), []);
  assert.deepEqual(compareCacheToBackend(null, null), []);
  assert.deepEqual(
    compareCacheToBackend(cache([['BOMBADIL-TEE-Red-M', 2]], 2), backend),
    ['cacheTotalQuantity', 'cacheLines'],
  );
  assert.deepEqual(
    compareCacheToBackend(cache([['BOMBADIL-TEE-Red-M', 1], ['BOMBADIL-TEE-Red-S', 2]], 3), backend),
    ['cacheLines'],
  );
});

test('product page scope stays on the configurable test product and needs a guest cart', () => {
  assert.throws(() => parseOptions(['--scope', 'pdp']), /--allow-cart/);
  const options = parseOptions(['--scope', 'pdp', '--allow-cart']);
  assert.equal(options.url, 'http://localhost:3000/products/bombadil-test-tee/bombadil-tee');
  assert.equal(selectSpecification(options), 'pdp-cart-specification.mjs');
  const args = buildArguments(options, 'trace.bin', 'spec.mjs');
  assert.deepEqual(args.filter((_, index) => args[index - 1] === '--allow-url'), [
    'http://localhost:3000/products/bombadil-test-tee/bombadil-tee',
    'http://localhost:3000/products/bombadil-test-tee/bombadil-tee?*',
  ]);
  assert.throws(() => parseOptions(['--scope', 'pdp', '--allow-cart', '--url', 'http://localhost:3000/cart']));
  assert.throws(() => parseOptions(['--scope', 'pdp', '--allow-cart', '--allow-order']));
});

test('--faults marks the product page start URL and needs the pdp scope', () => {
  assert.throws(() => parseOptions(['--scope', 'cart', '--allow-cart', '--faults']), /--scope pdp/);
  const options = parseOptions(['--scope', 'pdp', '--allow-cart', '--faults']);
  const args = buildArguments(options, 'trace.bin', 'spec.mjs');
  assert.equal(args.at(-2), 'http://localhost:3000/products/bombadil-test-tee/bombadil-tee?bombadil-faults=1');
});
