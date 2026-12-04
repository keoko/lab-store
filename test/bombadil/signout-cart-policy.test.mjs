import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cartQuantities, compareMergedCart } from './signout-cart-policy.mjs';

const line = (sku, quantity, variant, options = []) => ({
  product: { sku },
  quantity,
  ...(variant ? { configured_variant: { sku: variant }, configurable_options: options } : {}),
});
const cart = (items) => ({
  total_quantity: items.reduce((sum, item) => sum + item.quantity, 0),
  itemsV2: { total_count: items.length, items },
});
const read = (...items) => cartQuantities(cart(items));

test('merge comparison preserves both carts even when identical lines combine', () => {
  const customer = read(line('shirt', 1));
  const guest = read(line('shirt', 1), line('hat', 1));
  assert.deepEqual(compareMergedCart(customer, guest, read(line('shirt', 2), line('hat', 1))), []);
  const differences = compareMergedCart(customer, guest, read(line('shirt', 1), line('hat', 1)));
  assert.deepEqual(differences, [{ line: ['shirt', null, []], expected: 2, actual: 1 }]);
  assert.equal(compareMergedCart(customer, {}, read(line('shirt', 1), line('other', 1))).length, 1);
});

test('configurable variants stay distinct while option ordering is ignored', () => {
  const color = { option_label: 'Color', value_label: 'Red' };
  const size = { option_label: 'Size', value_label: 'S' };
  const customer = read(line('tee', 1, 'red-s', [color, size]));
  assert.deepEqual(compareMergedCart(customer, {}, read(line('tee', 1, 'red-s', [size, color]))), []);
  assert.equal(compareMergedCart(customer, {}, read(line('tee', 1, 'blue-s', [color, size]))).length, 2);
});

test('incomplete or inconsistent backend reads are inconclusive', () => {
  assert.throws(() => cartQuantities(null));
  assert.throws(() => cartQuantities({ total_quantity: 2, itemsV2: { total_count: 2, items: [line('a', 1)] } }));
  assert.throws(() => cartQuantities({ total_quantity: 2, itemsV2: { total_count: 1, items: [line('a', 1)] } }));
  assert.throws(() => cartQuantities(cart([line('', 1)])));
});
