import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { parseOptions } from './policy.mjs';
import {
  addressKey, addressSaveFlag, cartAmountsAreValid, checkoutFieldIds, displayedAmount, fieldValues,
  savedAddressKey, serverAddressBook, serverAddresses, serverCart, toggleSelectors,
} from './checkout-fuzz-policy.mjs';
import { combineRunReports, createRunReport, recordTraceState } from './campaign-report.mjs';

const campaignArgs = ['--scope', 'checkout', '--allow-cart', '--fuzz'];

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
      violations: [{ name: 'backendErrorsAreShown', violation: {} }],
    },
  });
  const [unshown] = silent.violations.values();
  assert.equal(unshown.message, 'setShippingAddressOnCart: Invalid Phone Number');
  assert.equal(silent.mutations, 1);
  assert.deepEqual(unshown.recentInputs, [['shipping_telephone', 'abc']]);
  assert.equal(result.exploredRuns, 1);
});
