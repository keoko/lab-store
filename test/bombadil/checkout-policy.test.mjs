import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canSubmitTestOrder, customerDataLeaks, testGuest, testOrderGuardProblems,
} from './checkout-policy.mjs';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { isAllowedUrl, parseOptions } from './policy.mjs';
import { signInRunProblems } from './checkout-signin-policy.mjs';
import { paymentRunProblems, paymentTransitionProblems } from './checkout-payment-policy.mjs';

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

test('payment transitions require a single guest sandbox run and forbid orders', () => {
  const args = ['--scope', 'checkout', '--allow-cart', '--payment-transitions'];
  const options = parseOptions(args);
  assert.equal(selectSpecification(options), 'checkout-payment-specification.mjs');
  const start = new URL(buildArguments(options, '/tmp/trace.bin', selectSpecification(options)).at(-2));
  assert.equal(start.searchParams.get('bombadil-payment-transitions'), '1');
  [
    ['--payment-transitions'],
    [...args, '--fuzz'], [...args, '--allow-order'], [...args, '--customer', 'signin'],
    [...args, '--sku', 'other'], [...args, '--scope', 'cart'],
  ].forEach((input) => assert.throws(() => parseOptions(input), input.join(' ')));
});

test('payment transitions compare fresh eligibility and selection, including lost and disabled choices', () => {
  const shown = { paymentMethod: 'checkmo', enabledPayments: ['checkmo'], orderReady: true };
  const server = {
    selected_payment_method: { code: 'checkmo' }, available_payment_methods: [{ code: 'checkmo' }],
  };
  assert.deepEqual(paymentTransitionProblems(shown, server, 'checkmo'), []);
  assert.ok(paymentTransitionProblems(shown, {
    ...server, selected_payment_method: { code: 'banktransfer' },
  }, 'checkmo').includes('selected payment differs from Commerce'));
  assert.ok(paymentTransitionProblems({ ...shown, enabledPayments: [] }, server, 'checkmo')
    .includes('selected payment is disabled or hidden'));
  assert.ok(paymentTransitionProblems({ ...shown, paymentMethod: null }, server, 'checkmo')
    .includes('eligible payment selection was lost or replaced'));
  const unavailable = { selected_payment_method: null, available_payment_methods: [] };
  assert.deepEqual(paymentTransitionProblems({
    paymentMethod: null, enabledPayments: [], orderReady: false,
  }, unavailable, 'checkmo'), []);
  assert.ok(paymentTransitionProblems(shown, unavailable, 'checkmo')
    .includes('selected payment is unavailable'));
  assert.ok(paymentTransitionProblems({ ...shown, paymentMethod: null }, unavailable, 'checkmo')
    .includes('order is enabled without a new eligible payment selection'));
  assert.throws(() => paymentTransitionProblems(shown, {}, 'checkmo'), /incomplete/);
});

test('payment results require all persisted transitions and retain failures', () => {
  const report = {
    stage: 'complete',
    checks: {
      selection: { differences: [] }, shipping: { differences: [] }, country: { differences: [] },
    },
  };
  assert.deepEqual(paymentRunProblems(report), []);
  assert.ok(paymentRunProblems().includes('country check missing'));
  delete report.checks.shipping;
  assert.ok(paymentRunProblems(report).includes('shipping check missing'));
  report.checks.shipping = { differences: ['shipping change did not persist'] };
  assert.deepEqual(paymentRunProblems(report), ['shipping: shipping change did not persist']);
  report.pending = 'country';
  assert.ok(paymentRunProblems(report).includes('payment scenario incomplete'));
});
