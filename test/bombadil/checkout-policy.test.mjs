import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canSubmitTestOrder, testGuest, testOrderGuardProblems } from './checkout-policy.mjs';
import { isAllowedUrl, parseOptions } from './policy.mjs';

const state = {
  path: '/checkout',
  attempted: false,
  prepared: true,
  preparedAge: 12000,
  termsAccepted: true,
  offlinePayment: true,
  shippingSelected: true,
};
const address = { ...testGuest, country: { code: 'US' }, street: ['100 Test Street'] };
const cart = {
  isGuest: true,
  isEmpty: false,
  email: testGuest.email,
  billingAddress: address,
  shippingAddresses: [{ ...address, selectedShippingMethod: { code: 'flatrate' } }],
  selectedPaymentMethod: { code: 'checkmo' },
};

test('order placement requires explicit checkout and cart opt-ins', () => {
  assert.equal(parseOptions(['--scope', 'checkout', '--allow-cart']).allowOrder, false);
  const options = parseOptions(['--scope', 'checkout', '--allow-cart', '--allow-order']);
  assert.equal(options.allowOrder, true);
  assert.equal(new URL(options.url).pathname, '/cart');
  [
    ['--allow-order'], ['--scope', 'cart', '--allow-cart', '--allow-order'],
    ['--scope', 'checkout'], ['--scope', 'checkout', '--allow-cart', '--url', 'http://localhost:3000/checkout'],
  ].forEach((args) => assert.throws(() => parseOptions(args)));
  assert.equal(isAllowedUrl(new URL('http://localhost:3000/order-details?orderRef=test'), 'checkout'), true);
  assert.equal(isAllowedUrl(new URL('http://localhost:3000/customer/create'), 'checkout'), false);
  assert.equal(isAllowedUrl(new URL('http://localhost:3000/search'), 'checkout'), false);
});

test('submission guard rejects repeat attempts, early submission and unaccepted terms', () => {
  assert.equal(canSubmitTestOrder(state, cart), true);
  [
    { attempted: true }, { preparedAge: 11999 }, { prepared: false },
    { termsAccepted: false }, { path: '/cart' }, { offlinePayment: false },
    { shippingSelected: false },
  ].forEach((change) => assert.equal(canSubmitTestOrder({ ...state, ...change }, cart), false));
});

test('submission guard permits only synthetic guest data with offline payment', () => {
  [
    { isGuest: false }, { isEmpty: true }, { email: 'someone@example.com' },
    { selectedPaymentMethod: { code: 'payment_services_paypal_hosted_fields' } },
    { billingAddress: { ...address, firstName: 'Other' } },
    { shippingAddresses: [] },
  ].forEach((change) => assert.equal(canSubmitTestOrder(state, { ...cart, ...change }), false));
});

test('submission guard names the checks a cart fails', () => {
  assert.deepEqual(testOrderGuardProblems(state, cart), []);
  assert.deepEqual(
    testOrderGuardProblems({ ...state, termsAccepted: false }, { ...cart, email: 'someone@example.com' }),
    ['termsAccepted', 'email'],
  );
  assert.deepEqual(
    testOrderGuardProblems(state, null).slice(0, 2),
    ['guestCart', 'nonEmptyCart'],
  );
});
