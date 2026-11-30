import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  addressFromInput, addressFromModel, createBackend, loadCheckout, validationError,
} from './checkout-harness.mjs';

const settings = { testCases: Number(process.env.HEGEL_TEST_CASES || 100) };

const name = gs.oneOf(gs.sampledFrom(['Ada', 'Grace', 'Zoë']), gs.text({ maxSize: 6 }));
const streetLine = gs.oneOf(gs.sampledFrom(['1 Main St', 'Apt 2']), gs.just(''), gs.text({ maxSize: 6 }));

const address = gs.composite((tc) => {
  const countryCode = tc.draw(gs.sampledFrom(['US', 'GB', 'DE']), 'country');
  return {
    firstName: tc.draw(name, 'firstName'),
    lastName: tc.draw(name, 'lastName'),
    street: tc.draw(gs.arrays(streetLine, { minSize: 1, maxSize: 3 }), 'street'),
    city: tc.draw(gs.oneOf(gs.sampledFrom(['Austin', 'Berlin']), gs.text({ maxSize: 6 })), 'city'),
    countryCode,
    ...(countryCode === 'US' && { region: tc.draw(gs.sampledFrom(['CA', 'TX']), 'region') }),
    postcode: tc.draw(gs.sampledFrom(['78701', '', '10115']), 'postcode'),
    telephone: tc.draw(gs.sampledFrom(['555-0100', '']), 'telephone'),
  };
});

const acceptedAddress = address.filter((input) => !validationError({
  firstname: input.firstName,
  lastname: input.lastName,
  city: input.city,
  country_code: input.countryCode,
  street: input.street,
}));

function settledCheck(state) {
  const { backend, checkout, calls } = state;
  assert.equal(backend.requests.length, calls.length, 'every address save reaches the backend once');
  calls.forEach(({ outcome, label }, index) => {
    const request = backend.requests[index];
    const failed = request.fault !== 'none' || request.errors.length > 0;
    assert.equal(outcome.status === 'rejected', failed, `${label} reports ${outcome.status}, backend ${failed ? 'failed' : 'succeeded'}`);
  });
  const cart = checkout.publishedCart();
  assert.deepEqual({
    shipping: addressFromModel(cart?.shippingAddresses?.[0]),
    billing: addressFromModel(cart?.billingAddress),
  }, {
    shipping: addressFromInput(backend.cart.shipping),
    billing: addressFromInput(backend.cart.billing),
  }, 'published checkout addresses match the backend cart');
}

function addressMachine({ addresses, faults }) {
  const enqueue = (tc, state, label, call) => {
    state.backend.faults.push(tc.draw(gs.sampledFrom(faults), 'fault'));
    const entry = { label };
    state.calls.push(entry);
    state.pending.push(call().then(
      () => { entry.outcome = { status: 'fulfilled' }; },
      (reason) => { entry.outcome = { status: 'rejected', reason }; },
    ));
  };
  return {
    rules: {
      editShipping: (tc, state) => {
        const input = tc.draw(addresses, 'shipping');
        enqueue(tc, state, 'setShippingAddress', () => state.checkout.setShippingAddress({ address: input }));
      },
      editBilling: (tc, state) => {
        const sameAsShipping = tc.draw(gs.booleans(), 'sameAsShipping');
        const input = sameAsShipping ? { sameAsShipping } : { address: tc.draw(addresses, 'billing') };
        enqueue(tc, state, 'setBillingAddress', () => state.checkout.setBillingAddress(input));
      },
      toggleBillToShipping: (tc, state) => {
        state.checkout.setBillToShipping(tc.draw(gs.booleans(), 'billToShipping'));
      },
      settle: async (_tc, state) => {
        await Promise.all(state.pending);
        state.pending = [];
        settledCheck(state);
      },
    },
  };
}

async function runAddressProperty({
  addresses, faults, mutate, testCases = settings.testCases,
}) {
  await hegel.testAsync(async (tc) => {
    const backend = createBackend();
    const checkout = await loadCheckout({ fetch: backend.fetch, mutate });
    const state = {
      backend, calls: [], pending: [], checkout,
    };
    const machine = addressMachine({ addresses, faults });
    await hegel.stateful.runAsync(tc, machine, state, { stepCount: 20 });
    await Promise.all(state.pending);
    settledCheck(state);
  }, { ...settings, testCases });
}

test('checkout publishes the backend address state after accepted edits, toggles and network failures', async () => {
  await runAddressProperty({ addresses: acceptedAddress, faults: ['none', 'network-before-commit'] });
});

test('the address property detects a queue that publishes a stale successful response', async () => {
  const staleQueue = (url, text) => (url.pathname.endsWith('/storefront-checkout/api.js')
    ? text.replace('o.resolve(a),n=a', 'o.resolve(a),n=n??a')
    : text);
  await assert.rejects(runAddressProperty({ addresses: acceptedAddress, faults: ['none'], mutate: staleQueue }), assert.AssertionError);
});

// Confirmed against the sandbox: with bill-to-shipping on, a rejected shipping address still
// commits `same_as_shipping` billing in the same request, but checkout publishes nothing.
test('checkout publishes the backend address state after rejected shipping addresses', { todo: 'known drop-in gap: partial address commit' }, async () => {
  await runAddressProperty({ addresses: address, faults: ['none'], testCases: 1000 });
});

test('a rejected shipping address with bill-to-shipping keeps checkout in sync', { todo: 'known drop-in gap: partial address commit' }, async () => {
  const backend = createBackend();
  const checkout = await loadCheckout({ fetch: backend.fetch });
  const valid = {
    firstName: 'Ada', lastName: 'Lovelace', street: ['1 Main St'], city: 'Austin', countryCode: 'US', region: 'TX',
  };
  checkout.setBillToShipping(false);
  await checkout.setShippingAddress({ address: valid });
  checkout.setBillToShipping(true);
  await assert.rejects(checkout.setShippingAddress({ address: { ...valid, street: [''] } }));
  const committedBilling = addressFromInput(backend.cart.billing);
  assert.deepEqual(committedBilling, addressFromInput(backend.cart.shipping), 'Commerce still copies shipping to billing');
  assert.deepEqual(addressFromModel(checkout.publishedCart().billingAddress), committedBilling, 'checkout shows the committed billing');
});

test('resaving the published shipping address preserves the backend address', async () => {
  await hegel.testAsync(async (tc) => {
    const backend = createBackend();
    const checkout = await loadCheckout({ fetch: backend.fetch });
    checkout.setBillToShipping(false);
    await checkout.setShippingAddress({ address: tc.draw(acceptedAddress, 'shipping') });
    const saved = addressFromInput(backend.cart.shipping);
    const published = checkout.publishedCart().shippingAddresses[0];
    await checkout.setShippingAddress({ address: checkout.addressInputFromModel(published) });
    assert.deepEqual(addressFromInput(backend.cart.shipping), saved);
  }, settings);
});
