import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canSubmitTestOrder, customerDataLeaks, testGuest, testOrderGuardProblems,
} from './checkout-policy.mjs';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { isAllowedUrl, parseOptions } from './policy.mjs';
import { signInRunProblems } from './checkout-signin-policy.mjs';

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

test('sign-out leaks are found in any place, ignoring case and URL encoding', () => {
  const email = 'bombadil+1-a@example.invalid';
  assert.deepEqual(customerDataLeaks([email, '7 Private Signout Road'], {
    'sessionStorage:selectedShippingAddress_addressData': '{"street":["7 PRIVATE SIGNOUT ROAD"]}',
    cookies: `x=1; mail=${encodeURIComponent(email)}`,
    'field:customer-email': '',
    page: 'Already have an account? Sign In',
  }), [
    { where: 'sessionStorage:selectedShippingAddress_addressData', value: '7 Private Signout Road' },
    { where: 'cookies', value: email },
  ]);
  assert.deepEqual(customerDataLeaks([null, '', 'abc'], { page: 'abc' }), []);
});

test('sign-out mode runs its own single-run checkout specification', () => {
  const options = parseOptions(['--scope', 'checkout', '--allow-cart', '--customer', 'signout']);
  const specification = selectSpecification(options);
  assert.equal(specification, 'checkout-signout-specification.mjs');
  const start = new URL(buildArguments(options, '/tmp/trace.bin', specification).at(-2));
  assert.equal(start.searchParams.get('bombadil-customer'), 'signout');
  [
    ['--scope', 'checkout', '--allow-cart', '--fuzz', '--customer', 'signout'],
    ['--scope', 'checkout', '--allow-cart', '--allow-order', '--customer', 'signout'],
    ['--scope', 'pdp', '--allow-cart', '--customer', 'signout'],
  ].forEach((args) => assert.throws(() => parseOptions(args), args.join(' ')));
});

test('checkout sign-in mode requires sandbox cart setup and forbids fuzzing or orders', () => {
  const options = parseOptions(['--scope', 'checkout', '--allow-cart', '--customer', 'signin']);
  assert.equal(selectSpecification(options), 'checkout-signin-specification.mjs');
  assert.equal(new URL(buildArguments(
    options,
    '/tmp/trace.bin',
    selectSpecification(options),
  ).at(-2)).searchParams.get('bombadil-customer'), 'signin');
  [
    ['--scope', 'checkout', '--customer', 'signin'],
    ['--scope', 'checkout', '--allow-cart', '--customer', 'signin', '--fuzz'],
    ['--scope', 'checkout', '--allow-cart', '--customer', 'signin', '--allow-order'],
    ['--scope', 'cart', '--allow-cart', '--customer', 'signin'],
  ].forEach((args) => assert.throws(() => parseOptions(args), args.join(' ')));
});

test('sign-in results require all three completed checks and retain failures', () => {
  const report = {
    stage: 'complete',
    checks: {
      cancel: { differences: [] }, rejected: { differences: [] }, success: { differences: [] },
    },
  };
  assert.deepEqual(signInRunProblems(report), []);
  assert.ok(signInRunProblems().includes('success check incomplete'));
  delete report.checks.rejected;
  assert.ok(signInRunProblems(report).includes('rejected check incomplete'));
  report.checks.rejected = { differences: ['guest cart changed'] };
  assert.deepEqual(signInRunProblems(report), ['rejected: guest cart changed']);
  report.pending = 'success';
  assert.ok(signInRunProblems(report).includes('sign-in scenario incomplete'));
});
