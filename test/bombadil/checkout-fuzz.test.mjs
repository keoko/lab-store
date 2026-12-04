import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { parseOptions } from './policy.mjs';
import {
  addressKey, addressSaveFlag, cartAmountsAreValid, checkoutFieldIds, displayedAmount, fieldValues,
  checkoutSaveOperation, isOrderMutation, orderCheckoutProblems, orderEmailProblems,
  renderedCartMismatches, renderedFormMismatches,
  savedAddressKey, serverAddressBook, serverAddresses, serverCart, toggleSelectors,
} from './checkout-fuzz-policy.mjs';
import { combineRunReports, createRunReport, recordTraceState } from './campaign-report.mjs';
import { emailRequestValue, feedbackContext } from './checkout-feedback-policy.mjs';
import { compareRejectedMethodCheckout, rejectedMethodCartQuery } from './checkout-method-policy.mjs';

const campaignArgs = ['--scope', 'checkout', '--allow-cart', '--fuzz'];

test('fresh method comparisons do not exempt rejected or unavailable selections', () => {
  const cart = {
    is_virtual: false,
    prices: { grand_total: { value: 15 } },
    selected_payment_method: { code: 'checkmo' },
    shipping_addresses: [{
      selected_shipping_method: {
        carrier_code: 'freeshipping', method_code: 'freeshipping', amount: { value: 0 },
      },
      available_shipping_methods: [
        { available: true, carrier_code: 'flatrate', method_code: 'flatrate' },
        { available: false, carrier_code: 'freeshipping', method_code: 'freeshipping' },
      ],
    }],
  };
  const shown = {
    shippingMethods: ['freeshipping - freeshipping'],
    shippingMethod: 'freeshipping - freeshipping',
    paymentMethod: 'checkmo',
    total: 10,
    shipping: 0,
  };
  assert.deepEqual(compareRejectedMethodCheckout(shown, cart).differences, [
    'shipping methods offered', 'selected shipping method unavailable', 'grand total',
  ]);
  assert.deepEqual(
    compareRejectedMethodCheckout(shown, cart).server.availableShippingMethods,
    ['flatrate - flatrate'],
    'Trace evidence must retain the fresh available-method oracle.',
  );
  assert.throws(() => compareRejectedMethodCheckout(shown, { ...cart, prices: {} }), /incomplete/);
  assert.deepEqual(compareRejectedMethodCheckout({ ...shown, total: 15 }, {
    ...cart, is_virtual: true, shipping_addresses: [],
  }).differences, []);
  assert.match(rejectedMethodCartQuery(false), /cart\(cart_id: \$id\)/);
  assert.match(rejectedMethodCartQuery(true), /customerCart/);
  assert.doesNotMatch(rejectedMethodCartQuery(true), /\$id/);
});

test('campaign invokes serial native fuzz with a non-ordering specification and exact routes', () => {
  const options = parseOptions(campaignArgs);
  const specification = selectSpecification(options);
  assert.equal(specification, 'checkout-fuzz-specification.mjs');
  const args = buildArguments(options, '/tmp/trace.bin', specification);
  assert.deepEqual(args.slice(0, 3), ['browser', 'fuzz', '--headless']);
  assert.equal(args[args.indexOf('--parallelism') + 1], '1');
  assert.equal(args[args.indexOf('--time-limit-fuzz') + 1], '5m');
  assert.equal(args[args.indexOf('--time-limit-run') + 1], '45s');
  assert.deepEqual(args.filter((_value, index) => args[index - 1] === '--allow-url'), [
    'http://localhost:3000/cart', 'http://localhost:3000/cart?*',
    'http://localhost:3000/checkout', 'http://localhost:3000/checkout?*',
  ]);
  assert.equal(args.includes('--exit-on-violation'), false);
});

test('campaign rejects order modes and unbounded durations without changing smoke limits', () => {
  [
    [...campaignArgs, '--allow-order'],
    [...campaignArgs, '--verify-order-data', '--allow-order'],
    ['--fuzz', '--allow-cart'],
    ['--scope', 'checkout', '--fuzz'],
    [...campaignArgs, '--time-limit', '61m'],
    [...campaignArgs, '--run-time-limit', '0s'],
    [...campaignArgs, '--run-time-limit', '14s'],
    [...campaignArgs, '--run-time-limit', '6m'],
    [...campaignArgs, '--time-limit', '20s'],
    ['--run-time-limit', '30s'],
    ['--time-limit', '6m'],
  ].forEach((args) => assert.throws(() => parseOptions(args), args.join(' ')));
  assert.equal(parseOptions([...campaignArgs, '--time-limit', '60m']).timeLimit, '60m');
  assert.equal(parseOptions([...campaignArgs, '--time-limit', '30s', '--run-time-limit', '15s']).runTimeLimit, '15s');
  assert.equal(selectSpecification(parseOptions([
    '--scope', 'checkout', '--allow-cart', '--allow-order', '--verify-order-data',
  ])), 'checkout-integrity-specification.mjs');
});

test('checkout input corpus contains bounded valid and invalid cases but no submission controls', () => {
  assert.ok(fieldValues('customer-email').includes(''));
  assert.ok(fieldValues('customer-email').includes('not-an-email'));
  assert.ok(fieldValues('customer-email').includes('bombadil@example.invalid'));
  assert.ok(fieldValues('shipping_street').some((value) => value.length === 256));
  assert.ok(fieldValues('billing_postcode').includes('ABCDE'));
  assert.deepEqual(fieldValues('password'), []);
  assert.deepEqual(fieldValues('credit-card-number'), []);
  assert.ok(checkoutFieldIds.every((id) => !/password|card|submit|order/.test(id)));
  assert.ok(toggleSelectors.every((selector) => selector.includes('checkbox')));
  assert.ok(checkoutFieldIds.flatMap(fieldValues).every((value) => value.length <= 256));
});

test('server addresses come only from carts with full billing and shipping addresses', () => {
  const address = {
    firstname: 'Test',
    lastname: 'Guest',
    street: ['1 St'],
    city: 'Austin',
    postcode: '78758',
    region: { code: 'TX' },
    country: { code: 'US' },
    telephone: '1',
    company: null,
  };
  const partial = { data: { cart: { shipping_addresses: [{ postcode: '78758' }], billing_address: null } } };
  assert.equal(serverAddresses(partial), null);
  assert.equal(serverAddresses({ data: null, errors: [{ message: 'x' }] }), null);
  const same = serverAddresses({
    data: { m: { cart: { billing_address: { ...address, company: '' }, shipping_addresses: [address] } } },
  });
  assert.equal(same.billing, same.shipping);
  const moved = serverAddresses({
    data: { cart: { billing_address: { ...address, city: 'Dallas' }, shipping_addresses: [address] } },
  });
  assert.notEqual(moved.billing, moved.shipping);
});

test('server cart reports only the selections and total present in the response', () => {
  assert.deepEqual(serverCart({ data: { cart: { email: 'x' } } }), {});
  assert.deepEqual(serverCart({ data: null, errors: [{ message: 'x' }] }), {});
  assert.deepEqual(serverCart({
    data: {
      setPaymentMethodOnCart: {
        cart: {
          shipping_addresses: [{ selected_shipping_method: { carrier_code: 'flatrate', method_code: 'flatrate', amount: { value: 15 } } }],
          selected_payment_method: { code: 'cashondelivery' },
          itemsV2: { items: [{ prices: { price: { value: 10 } } }] },
        },
      },
    },
  }), { shipping: { code: 'flatrate - flatrate', amount: 15 }, payment: 'cashondelivery' });
  assert.deepEqual(serverCart({
    data: {
      cart: {
        prices: { grand_total: { value: 45 } },
        shipping_addresses: [{ selected_shipping_method: null }],
        selected_payment_method: { code: '' },
      },
    },
  }), { grandTotal: 45, shipping: null, payment: null });
});

test('customer and SKU modes are explicit, checkout-only and passed through the start URL', () => {
  const start = (args) => {
    const options = parseOptions(args);
    const values = buildArguments(options, '/tmp/trace.bin', selectSpecification(options));
    return new URL(values.at(-2));
  };
  assert.equal(start(campaignArgs).href, 'http://localhost:3000/cart');
  const url = start([...campaignArgs, '--customer', 'new', '--sku', 'virtual-1']);
  assert.equal(url.pathname, '/cart');
  assert.equal(url.searchParams.get('bombadil-customer'), 'new');
  assert.equal(url.searchParams.get('bombadil-sku'), 'virtual-1');
  [
    [...campaignArgs, '--customer', 'admin'],
    [...campaignArgs, '--sku', 'a b'],
    [...campaignArgs, '--sku', '../x'],
    ['--allow-cart', '--customer', 'new'],
    ['--scope', 'checkout', '--allow-cart', '--allow-order', '--customer', 'new'],
  ].forEach((args) => assert.throws(() => parseOptions(args), args.join(' ')));
});

test('saved, address book and cart addresses compare on the same fields', () => {
  const saved = {
    id: 5,
    firstname: 'Saved',
    lastname: 'Dallas',
    street: ['2 Saved Street'],
    city: 'Dallas',
    postcode: '78758',
    country_code: 'US',
    telephone: '2025550100',
    region: { region: 'Texas', region_code: 'TX', region_id: 57 },
  };
  const onCart = {
    ...saved, id: 1, region: { code: 'TX', label: 'Texas' }, country: { code: 'US' }, company: null,
  };
  assert.equal(savedAddressKey(saved), addressKey(onCart));
  assert.notEqual(savedAddressKey({ ...saved, city: 'Austin' }), addressKey(onCart));
  assert.deepEqual(serverAddressBook({
    data: { customer: { addresses: [{ ...saved, id: 7 }, saved] } },
  }).map((entry) => entry.id), ['5', '7']);
  assert.deepEqual(serverAddressBook({ data: { customer: { addresses: [] } } }), []);
  assert.equal(serverAddressBook({
    data: { customer: { addresses: [{ country_code: 'US', postcode: '78758' }] } },
  }), null);
  assert.equal(serverAddressBook({ data: { cart: {} } }), null);
});

test('address requests report the save-in-address-book flag only for new addresses', () => {
  const body = (variables) => JSON.stringify({ query: 'mutation x', variables });
  assert.deepEqual(addressSaveFlag(body({
    shippingAddress: { address: { city: 'Austin', save_in_address_book: true } },
  })), { kind: 'shipping', save: true });
  assert.deepEqual(addressSaveFlag(body({
    billingAddress: { address: { save_in_address_book: false } },
  })), { kind: 'billing', save: false });
  assert.equal(addressSaveFlag(body({ shippingAddress: { customer_address_id: 2 } })), null);
  assert.equal(addressSaveFlag('mutation setShippingAddressOnCart { x }'), null);
  assert.deepEqual(serverCart({ data: { cart: { is_virtual: true } } }), { isVirtual: true });
});

const money = (value) => ({ value, currency: 'USD' });
const cartLine = (sku, quantity, rowTotal, extra = {}) => ({
  quantity,
  product: { sku },
  prices: {
    row_total: money(rowTotal),
    row_total_including_tax: money(rowTotal),
    total_item_discount: money(0),
  },
  ...extra,
});

test('server cart reports complete line items and the subtotals the UI may show', () => {
  const cart = serverCart({
    data: {
      cart: {
        prices: {
          grand_total: money(45),
          subtotal_excluding_tax: money(30),
          subtotal_including_tax: money(32.4),
          subtotal_with_discount_excluding_tax: money(27),
        },
        itemsV2: {
          items: [
            cartLine('ADB150', 2, 20),
            cartLine('MH01', 1, 10, {
              configured_variant: { sku: 'MH01-XS-Black' },
              prices: { row_total: money(10), total_item_discount: money(3) },
            }),
          ],
        },
      },
    },
  });
  assert.deepEqual(cart.subtotal, [30, 32.4, 27]);
  assert.deepEqual(cart.items, [
    { skus: ['ADB150'], quantity: 2, rowTotals: [20, 20, 20, 20] },
    { skus: ['MH01', 'MH01-XS-Black'], quantity: 1, rowTotals: [10, 7] },
  ]);
  assert.deepEqual(serverCart({ data: { cart: { itemsV2: { items: [] } } } }), { items: [] });
});

test('rendered cart must show exactly the server lines, subtotal, shipping and total', () => {
  const server = {
    items: [
      { skus: ['ADB150'], quantity: 2, rowTotals: [20] },
      { skus: ['MH01', 'MH01-XS-Black'], quantity: 1, rowTotals: [10, 7] },
    ],
    subtotal: [30, 27],
    shipping: { code: 'flatrate - flatrate', amount: 15 },
    grandTotal: 42,
  };
  const shown = {
    items: [
      { sku: 'MH01-XS-Black', quantity: 1, rowTotal: 7 },
      { sku: 'ADB150', quantity: 2, rowTotal: 20 },
    ],
    subtotal: 27,
    shipping: 15,
    total: 42,
  };
  assert.deepEqual(renderedCartMismatches(shown, server), []);
  [
    [{ items: [shown.items[1]] }, ['items.MH01-XS-Black']],
    [{ items: [...shown.items, { sku: 'EXTRA', quantity: 1, rowTotal: 0 }] }, ['items.EXTRA']],
    [{ items: [shown.items[0], { ...shown.items[1], quantity: 1 }] }, ['items.ADB150', 'items.ADB150']],
    [{ items: [shown.items[0], { ...shown.items[1], rowTotal: 10 }] }, ['items.ADB150', 'items.ADB150']],
    [{ subtotal: 30.01 }, ['subtotal']],
    [{ shipping: null }, ['shipping']],
    [{ total: 45 }, ['total']],
    [{ total: null }, ['total']],
  ].forEach(([change, expected]) => {
    assert.deepEqual(renderedCartMismatches({ ...shown, ...change }, server), expected);
  });
  assert.deepEqual(renderedCartMismatches(
    {
      items: [], subtotal: null, shipping: null, total: null,
    },
    { shipping: null },
  ), [], 'values the server has not reported are not judged');
});

const graphqlAddress = {
  firstname: 'Bombadil',
  lastname: 'Test',
  company: null,
  street: ['100 Test Street'],
  city: 'Austin',
  postcode: '78758',
  telephone: '2025550100',
  vat_id: null,
  country: { code: 'US' },
  region: { code: 'TX', label: 'Texas', region_id: 57 },
};

test('server cart reports the cart email and full addresses, ignoring customers and partial carts', () => {
  const cart = serverCart({
    data: {
      customer: { email: 'customer@example.invalid' },
      setGuestEmailOnCart: {
        cart: {
          is_virtual: false,
          email: 'cart@example.invalid',
          billing_address: graphqlAddress,
          shipping_addresses: [graphqlAddress],
        },
      },
    },
  });
  assert.equal(cart.email, 'cart@example.invalid');
  assert.equal(cart.billingAddress.regionCode, 'TX');
  assert.deepEqual(cart.shippingAddress.street, ['100 Test Street']);
  const partial = serverCart({
    data: { cart: { shipping_addresses: [{ country: { code: 'US' }, postcode: '78758' }] } },
  });
  assert.equal('shippingAddress' in partial, false);
  assert.deepEqual(serverCart({
    data: {
      cart: {
        is_virtual: false, email: null, billing_address: null, shipping_addresses: [],
      },
    },
  }), {
    isVirtual: false, email: null, billingAddress: null, shippingAddress: null,
  });
});

test('visible valid forms must show exactly the server email and addresses', () => {
  const formAddress = {
    firstname: 'Bombadil',
    lastname: 'Test',
    company: '',
    street: ['100 Test Street', ''],
    city: 'Austin',
    postcode: '78758',
    telephone: '2025550100',
    vat_id: '',
    country: 'US',
    region: 'TX',
    regionIsCode: true,
    valid: true,
  };
  const saved = serverCart({
    data: {
      cart: {
        is_virtual: false,
        email: 'bombadil@example.invalid',
        billing_address: graphqlAddress,
        shipping_addresses: [graphqlAddress],
      },
    },
  });
  const form = {
    email: { value: ' bombadil@example.invalid ', valid: true },
    shipping: formAddress,
    billing: { ...formAddress, street: ['100  Test Street'] },
    billToShipping: false,
  };
  assert.deepEqual(renderedFormMismatches(form, saved), []);
  [
    [{ email: { value: 'other@example.invalid', valid: true } }, ['email']],
    [{ shipping: { ...formAddress, street: ['101 Test Street', ''] } }, ['shipping.street']],
    [{ shipping: { ...formAddress, street: ['100 Test Street', 'Suite 2'] } }, ['shipping.street']],
    [{ billing: { ...formAddress, telephone: 'abc' } }, ['billing.telephone']],
    [{ billing: { ...formAddress, region: 'CA' } }, ['billing.region']],
    [{ billing: { ...formAddress, region: 'Texas', regionIsCode: false } }, []],
    [{ billing: null, billToShipping: true, shipping: { ...formAddress, city: 'Dallas' } },
      ['shipping.city', 'billing.city']],
    [{ billing: null, billToShipping: false, shipping: formAddress }, []],
  ].forEach(([change, expected]) => {
    assert.deepEqual(renderedFormMismatches({ ...form, ...change }, saved), expected);
  });
  const stale = { ...formAddress, city: 'Dallas' };
  assert.deepEqual(renderedFormMismatches({
    email: { value: 'not-an-email', valid: false },
    shipping: { ...stale, valid: false },
    billing: { ...stale, valid: false },
  }, saved), [], 'forms failing client validation are not judged');
  assert.deepEqual(renderedFormMismatches(form, {
    email: null, shippingAddress: null,
  }), [], 'missing server values are not judged');
});

test('displayed amounts parse currency, thousands separators and free shipping', () => {
  assert.equal(displayedAmount('Total$1,234.50'), 1234.5);
  assert.equal(displayedAmount('Free'), 0);
  assert.equal(displayedAmount('-$5.00'), -5);
  assert.equal(displayedAmount('Calculated at checkout'), null);
  assert.equal(displayedAmount(undefined), null);
});

test('amount property rejects nonfinite, negative and nonnumeric totals', () => {
  const cart = (value) => ({ total: { includingTax: { value, currency: 'USD' } } });
  assert.equal(cartAmountsAreValid(null), true);
  assert.equal(cartAmountsAreValid(cart(0)), true);
  assert.equal(cartAmountsAreValid(cart(15)), true);
  [-1, NaN, Infinity, '15'].forEach((value) => assert.equal(cartAmountsAreValid(cart(value)), false));
});

test('only order mutations are treated as order requests', () => {
  [
    '{"query":"mutation PLACE_ORDER_MUTATION($cartId: String!) { placeOrder(input: {cart_id: $cartId}) { errors { code } } }"}',
    '{"query":"mutation setPaymentMethodAndPlaceOrder($cartId: String!) { x }"}',
    'mutation PLACE_NEGOTIABLE_QUOTE_ORDER_MUTATION { placeNegotiableQuoteOrder { order { number } } }',
  ].forEach((text) => assert.equal(isOrderMutation(text), true, text));
  [
    'query {\n  PLACE_ORDER: recaptchaFormConfig(formType: PLACE_ORDER) { is_enabled }\n}',
    'mutation setGuestEmail { setGuestEmailOnCart { cart { email } } }',
  ].forEach((text) => assert.equal(isOrderMutation(text), false, text));
});

test('an order request is judged against the email shown when it was issued', () => {
  const order = {
    emailSaves: 0, field: 'new@example.invalid', cartEmailKnown: true, cartEmail: ' new@example.invalid',
  };
  assert.deepEqual(orderEmailProblems(order), []);
  assert.deepEqual(orderEmailProblems({ ...order, emailSaves: 1 }), ['email save in flight']);
  assert.deepEqual(orderEmailProblems({ ...order, cartEmail: 'old@example.invalid' }), ['cart email differs']);
  assert.deepEqual(orderEmailProblems({ ...order, cartEmail: null }), ['cart email differs']);
  assert.deepEqual(orderEmailProblems({ ...order, cartEmailKnown: false, cartEmail: null }), []);
  assert.deepEqual(orderEmailProblems({ ...order, field: null, cartEmail: 'old@example.invalid' }), []);
});

test('checkout order checks detect pending saves and changed methods without inventing server data', () => {
  const order = {
    checkoutSaves: [],
    form: {},
    shippingMethod: 'flat - flat',
    paymentMethod: 'checkmo',
    cart: { shipping: { code: 'flat - flat' }, payment: 'checkmo' },
  };
  assert.deepEqual(orderCheckoutProblems(order), []);
  assert.deepEqual(
    orderCheckoutProblems({ ...order, checkoutSaves: ['shippingaddress'] }),
    ['shippingaddress save in flight'],
  );
  assert.deepEqual(
    orderCheckoutProblems({ ...order, cart: { shipping: null, payment: 'banktransfer' } }),
    ['shipping method differs', 'payment method differs'],
  );
  assert.deepEqual(orderCheckoutProblems({ ...order, cart: {} }), []);
  assert.deepEqual(orderCheckoutProblems({
    ...order, combinedPayment: true, cart: { payment: 'banktransfer' },
  }), []);
});

test('checkout save detection excludes queries and recognizes mutation variants', () => {
  assert.equal(checkoutSaveOperation('mutation setShippingAddressesOnCart { x }'), 'shippingaddress');
  assert.equal(checkoutSaveOperation('mutation SET_BILLING_ADDRESS_ON_CART { x }'), 'billingaddress');
  assert.equal(checkoutSaveOperation('mutation SET_SHIPPING_METHODS_ON_CART { x }'), 'shippingmethod');
  assert.equal(checkoutSaveOperation('mutation setPaymentMethodOnCart { x }'), 'paymentmethod');
  assert.equal(checkoutSaveOperation('query setShippingMethodsOnCart { x }'), null);
  assert.equal(checkoutSaveOperation('mutation setGuestEmailOnCart { x }'), null);
});

test('campaign reporting counts Place order requests blocked on each page', () => {
  const report = createRunReport('trace-0.bin');
  const row = (page, blockedOrderCount) => ({
    index: 0,
    metadata: {
      state: { url: 'http://localhost:3000/checkout' },
      action: { Custom: { name: 'fuzzEmailThenPlaceOrder', arguments: ['bombadil@example.invalid', 0] } },
      snapshots: [{ name: 'backend', value: { page, blockedOrderCount } }],
      violations: [],
    },
  });
  [row('a', 1), row('a', 2), row('a', 2), row('b', 1)].forEach((state) => recordTraceState(report, state));
  const result = combineRunReports([report]);
  assert.equal(result.blockedOrders, 3);
  assert.equal(result.mutations, 4);
  assert.equal(result.orderAttempts, 0);
});

test('campaign race coverage counts each blocked request once and retains later response data', () => {
  const report = createRunReport('trace-0.bin');
  const row = (cart) => ({
    index: 0,
    metadata: {
      state: { url: 'http://localhost:3000/checkout' },
      action: { Custom: { name: 'fuzzCheckoutThenPlaceOrder', arguments: ['address', 'shipping_city'] } },
      snapshots: [{
        name: 'backend',
        value: {
          page: 'page', blockedOrderCount: 1, blockedOrders: [{ at: 5, kind: 'address', cart }],
        },
      }],
      violations: [],
    },
  });
  recordTraceState(report, row({}));
  recordTraceState(report, row({ shippingAddress: { city: 'Austin' }, payment: 'checkmo' }));
  recordTraceState(report, row({}));
  const result = combineRunReports([report]);
  assert.deepEqual(result.checkoutRaceOrders, {
    address: 1, method: 0, addressKnown: 1, methodKnown: 1,
  });
  assert.equal(result.mutations, 3);
});

test('checkout race violations report the concrete mismatch', () => {
  const report = createRunReport('trace-0.bin');
  recordTraceState(report, {
    index: 1,
    metadata: {
      state: { url: 'http://localhost:3000/checkout' },
      action: null,
      snapshots: [{
        name: 'backend',
        value: {
          page: 'page',
          blockedOrderCount: 1,
          blockedOrders: [{
            at: 5,
            kind: 'method',
            form: {},
            checkoutSaves: [],
            shippingMethod: null,
            paymentMethod: 'checkmo',
            cart: { payment: null },
          }],
        },
      }],
      violations: [{ name: 'placeOrderUsesShownCheckout', violation: {} }],
    },
  });
  assert.equal(combineRunReports([report]).violations[0].message, 'method: payment method differs');
});

test('feedback reports retain the timed-out rejection, not a newer or already resolved error', () => {
  const original = {
    at: 100, operation: 'setShippingAddressOnCart', messages: ['Invalid Phone Number'],
  };
  const newer = { at: 5500, operation: 'setBillingAddress', messages: ['City required'] };
  const report = createRunReport('trace-0.bin');
  ['backendErrorsAreShown', 'addressErrorsAreShown'].forEach((name) => {
    recordTraceState(report, {
      index: 10,
      metadata: {
        state: { url: 'http://localhost:3000/checkout' },
        action: null,
        snapshots: [{
          name: 'backend',
          value: {
            page: 'page',
            now: 6000,
            errors: [{ ...original, superseded: true, shown: true }, newer],
          },
        }],
        violations: [{
          name,
          violation: {
            Always: {
              violation: {
                Eventually: {
                  subformula: { Thunk: { function: feedbackContext('page', original) } },
                  reason: { TimedOut: 6000000 },
                },
              },
            },
          },
        }],
      },
    });
  });
  const { violations } = combineRunReports([report]);
  assert.equal(violations.length, 2);
  violations.forEach((violation) => {
    assert.equal(violation.message, 'setShippingAddressOnCart: Invalid Phone Number');
    assert.deepEqual(violation.feedbackErrors, [{ page: 'page', ...original }]);
  });
});

test('email feedback correlation reads known request variables without guessing opaque values', () => {
  const variables = { email: 'test@example.invalid' };
  assert.equal(emailRequestValue(
    'setGuestEmail',
    '/graphql',
    JSON.stringify({ variables }),
  ), variables.email);
  assert.equal(emailRequestValue(
    'isEmailAvailable',
    `/graphql?variables=${encodeURIComponent(JSON.stringify(variables))}`,
    '',
  ), variables.email);
  assert.equal(emailRequestValue(
    'setBillingAddress',
    '/graphql',
    JSON.stringify({ variables }),
  ), null);
  assert.equal(emailRequestValue('setGuestEmail', '/graphql', 'mutation setGuestEmail { x }'), null);
  assert.equal(emailRequestValue(
    'setGuestEmail',
    '/graphql',
    JSON.stringify({ variables: { email: 123 } }),
  ), null);
});

test('campaign reporting counts distinct inputs, repeated violations, resets and order attempts', () => {
  const first = createRunReport('trace-0.bin');
  const row = (index, action, changes = {}) => ({
    index,
    metadata: {
      state: { url: 'http://localhost:3000/checkout' },
      action,
      snapshots: [{ name: 'checkoutState', value: { seeded: false, quantity: 0, ...changes } }],
      violations: [{ name: 'noConsoleErrors', violation: { message: 'Unexpected error' } }],
    },
  });
  const edit = { Custom: { name: 'fuzzCheckoutField', arguments: ['customer-email', 'not-an-email'] } };
  const anotherEdit = {
    Custom: { name: 'fuzzCheckoutField', arguments: ['shipping_postcode', 'ABCDE'] },
  };
  recordTraceState(first, row(0, null));
  recordTraceState(first, row(1, edit));
  recordTraceState(first, row(2, edit));
  recordTraceState(first, row(3, anotherEdit));
  const second = createRunReport('trace-1.bin');
  recordTraceState(second, row(0, null));
  recordTraceState(second, row(1, { Custom: { name: 'placeOneOfflineTestOrder' } }, {
    attempted: true, orderCount: 1,
  }));
  const result = combineRunReports([first, second]);
  assert.equal(result.runs, 2);
  assert.equal(result.states, 6);
  assert.equal(result.mutations, 3);
  assert.equal(result.uniqueInputs, 2);
  assert.equal(result.freshBrowserRuns, 2);
  assert.equal(result.orderAttempts, 1);
  assert.equal(result.ordersObserved, 1);
  assert.equal(result.violations[0].reports, 4);
  assert.deepEqual(result.violations[0].recentInputs, []);
  const late = createRunReport('trace-2.bin');
  recordTraceState(late, {
    index: 0,
    metadata: {
      state: { url: 'http://localhost:3000/checkout' },
      action: anotherEdit,
      snapshots: [{ name: 'loadDiagnostics', value: { checkoutElements: 0 } }],
      violations: [{ name: 'checkoutBecomesUsable', violation: {} }],
    },
  });
  const [stall] = late.violations.values();
  assert.deepEqual(stall.recentInputs, [['shipping_postcode', 'ABCDE']]);
  assert.deepEqual(stall.diagnostics, { checkoutElements: 0 });
  const silent = createRunReport('trace-3.bin');
  recordTraceState(silent, {
    index: 0,
    metadata: {
      state: { url: 'http://localhost:3000/checkout' },
      action: { Custom: { name: 'fuzzCheckoutFieldAndHold', arguments: ['shipping_telephone', 'abc'] } },
      snapshots: [{
        name: 'backend',
        value: {
          errors: [
            { operation: 'setGuestEmail', messages: ['Invalid email format'], shown: true },
            { operation: 'setShippingAddressOnCart', messages: ['Invalid Phone Number'], shown: false },
          ],
        },
      }],
      violations: [{
        name: 'backendErrorsAreShown',
        violation: {
          Eventually: {
            subformula: {
              Thunk: {
                function: feedbackContext('page', {
                  operation: 'setShippingAddressOnCart', messages: ['Invalid Phone Number'],
                }),
              },
            },
            reason: { TimedOut: 1 },
          },
        },
      }],
    },
  });
  const [unshown] = silent.violations.values();
  assert.equal(unshown.message, 'setShippingAddressOnCart: Invalid Phone Number');
  assert.equal(silent.mutations, 1);
  assert.deepEqual(unshown.recentInputs, [['shipping_telephone', 'abc']]);
  assert.equal(result.exploredRuns, 1);
});
