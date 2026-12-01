import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareCartToIntent, compareOrderToIntent } from './order-integrity.mjs';
import { parseOptions } from './policy.mjs';

const address = {
  firstname: 'Bombadil',
  lastname: 'Test',
  company: '',
  street: ['100 Test Street'],
  city: 'Austin',
  postcode: '78758',
  telephone: '2025550100',
  country_code: 'US',
  region: 'Texas',
};
const intent = {
  email: 'bombadil-checkout@example.invalid',
  shipping_address: { ...address, street: ['101 Test Street'] },
  billing_address: address,
  shipping_value: 'flatrate - flatrate',
  shipping_method: 'Flat Rate - Fixed',
  payment_method: 'checkmo',
  items: [{ sku: 'ADB150', quantity: 2 }, { sku: 'MH01-XS-Black', quantity: 1 }],
  total: 45,
};
const order = {
  ...intent,
  number: 'synthetic-order',
  payment_methods: [{ type: 'checkmo' }],
  items: [
    { product_sku: 'MH01-XS-Black', quantity_ordered: 1 },
    { product_sku: 'ADB150', quantity_ordered: 2 },
  ],
  total: { grand_total: { value: 45 } },
};

test('integrity mode requires explicit sandbox cart and order opt-ins', () => {
  [
    ['--verify-order-data'],
    ['--scope', 'checkout', '--allow-cart', '--verify-order-data'],
  ].forEach((args) => assert.throws(() => parseOptions(args)));
  assert.equal(parseOptions([
    '--scope', 'checkout', '--allow-cart', '--allow-order', '--verify-order-data',
  ]).verifyOrderData, true);
});

test('fresh order fields match the captured intent, allowing harmless formatting', () => {
  assert.deepEqual(compareOrderToIntent(intent, order, order.number), []);
  const formatted = {
    ...order,
    billing_address: { ...address, telephone: '(202) 555-0100', company: null },
  };
  assert.deepEqual(compareOrderToIntent(intent, formatted, order.number), []);
});

test('order comparison detects stale, missing and swapped address fields', () => {
  ['shipping_address', 'billing_address'].forEach((key) => {
    Object.keys(address).forEach((field) => {
      const changed = { ...order, [key]: { ...order[key], [field]: field === 'street' ? ['Wrong'] : 'Wrong' } };
      assert.deepEqual(compareOrderToIntent(intent, changed, order.number), [`${key}.${field}`]);
    });
  });
  assert.deepEqual(compareOrderToIntent(intent, {
    ...order, shipping_address: address, billing_address: intent.shipping_address,
  }, order.number), ['shipping_address.street', 'billing_address.street']);
  assert.ok(compareOrderToIntent(intent, { ...order, billing_address: null }, order.number).length);
});

test('order comparison independently checks email, shipping, payment, lines, total and order identity', () => {
  [
    [{ email: 'stale@example.invalid' }, 'email'],
    [{ shipping_method: 'Free Shipping' }, 'shipping_method'],
    [{ payment_methods: [{ type: 'banktransfer' }] }, 'payment_method'],
    [{ payment_methods: [] }, 'payment_method'],
    [{ number: 'another-order' }, 'number'],
    [{ items: [order.items[0]] }, 'items'],
    [{ items: [order.items[0], { product_sku: 'ADB150', quantity_ordered: 1 }] }, 'items'],
    [{ items: [...order.items, { product_sku: 'EXTRA', quantity_ordered: 1 }] }, 'items'],
    [{ total: { grand_total: { value: 40 } } }, 'total'],
    [{ total: null }, 'total'],
  ].forEach(([change, field]) => {
    assert.deepEqual(compareOrderToIntent(intent, { ...order, ...change }, order.number), [field]);
  });
  assert.ok(compareOrderToIntent(intent, null, order.number).includes('number'));
});

test('cart preflight compares frontend intent without accepting stale billing or shipping choices', () => {
  const toCart = (value) => ({
    firstName: value.firstname,
    lastName: value.lastname,
    street: value.street,
    city: value.city,
    postCode: value.postcode,
    telephone: value.telephone,
    country: { code: value.country_code },
    region: { name: value.region },
  });
  const method = { value: intent.shipping_value, carrier: { title: 'Flat Rate' }, title: 'Fixed' };
  const cart = {
    email: intent.email,
    billingAddress: toCart(address),
    shippingAddresses: [{
      ...toCart(intent.shipping_address), selectedShippingMethod: method,
    }],
    selectedPaymentMethod: { code: 'checkmo' },
  };
  assert.deepEqual(compareCartToIntent(intent, cart), []);
  assert.deepEqual(compareCartToIntent(intent, {
    ...cart, billingAddress: toCart(intent.shipping_address),
  }), ['billing_address.street']);
  assert.ok(compareCartToIntent(intent, {
    ...cart,
    shippingAddresses: [{
      ...cart.shippingAddresses[0],
      selectedShippingMethod: { ...method, value: 'wrong' },
    }],
  }).includes('shipping_value'));
});
