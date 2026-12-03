import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  acceptedAddressInput, addressFromBackend, addressFromModel, addressInput, createBackend,
  loadCheckout, savesWithError,
} from './checkout-harness.mjs';
import { detects, knownGap } from './known-gap.mjs';
import { track } from './calls.mjs';

const settings = { testCases: Number(process.env.HEGEL_TEST_CASES || 100) };

// Most random addresses break some rule, so half the draws come from accepted addresses.
// Addresses Commerce saves and then fails on are a separate known gap (numeric region text).
const address = gs.oneOf(acceptedAddressInput, addressInput)
  .filter((input) => !savesWithError(input));
const acceptedAddress = acceptedAddressInput;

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
    shipping: addressFromBackend(backend.cart.shipping),
    billing: addressFromBackend(backend.cart.billing),
  }, 'published checkout addresses match the backend cart');
}

// With bill-to-shipping on, a rejected shipping address partially commits (a known gap), so
// unless `partialCommits` only accepted shipping addresses are drawn then.
function addressMachine({ faults, partialCommits }) {
  const enqueue = (tc, state, label, call) => {
    state.backend.faults.push(tc.draw(gs.sampledFrom(faults), 'fault'));
    state.pending.push(track(state.calls, label, call()).settled);
  };
  return {
    rules: {
      editShipping: (tc, state) => {
        const addresses = state.billToShipping && !partialCommits ? acceptedAddress : address;
        const input = tc.draw(addresses, 'shipping');
        enqueue(tc, state, 'setShippingAddress', () => state.checkout.setShippingAddress({ address: input }));
      },
      editBilling: (tc, state) => {
        const sameAsShipping = tc.draw(gs.booleans(), 'sameAsShipping');
        const input = sameAsShipping ? { sameAsShipping } : { address: tc.draw(address, 'billing') };
        enqueue(tc, state, 'setBillingAddress', () => state.checkout.setBillingAddress(input));
      },
      toggleBillToShipping: (tc, state) => {
        state.billToShipping = tc.draw(gs.booleans(), 'billToShipping');
        state.checkout.setBillToShipping(state.billToShipping);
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
  faults, mutate, partialCommits = false, testCases = settings.testCases,
}) {
  await hegel.testAsync(async (tc) => {
    const backend = createBackend();
    const checkout = await loadCheckout({ fetch: backend.fetch, mutate });
    const billToShipping = tc.draw(gs.booleans(), 'billToShipping');
    checkout.setBillToShipping(billToShipping);
    const state = {
      backend, calls: [], pending: [], checkout, billToShipping,
    };
    const machine = addressMachine({ faults, partialCommits });
    await hegel.stateful.runAsync(tc, machine, state, { stepCount: 20 });
    await Promise.all(state.pending);
    settledCheck(state);
  }, { ...settings, testCases });
}

test('checkout publishes the backend address state after edits, toggles and network failures', async () => {
  await runAddressProperty({ faults: ['none', 'network-before-commit'] });
});

test('the address property detects a queue that publishes a stale successful response', async () => {
  const staleQueue = (url, text) => (url.pathname.endsWith('/storefront-checkout/api.js')
    ? text.replace('o.resolve(a),n=a', 'o.resolve(a),n=n??a')
    : text);
  await detects(
    () => runAddressProperty({ faults: ['none'], mutate: staleQueue }),
    /^published checkout addresses match the backend cart$/,
  );
});

// Confirmed against the sandbox: with bill-to-shipping on, a rejected shipping address still
// commits `same_as_shipping` billing in the same request, but checkout publishes nothing.
test('known gap (partial address commit): checkout publishes the backend address state after rejected shipping addresses with bill-to-shipping', async () => {
  await knownGap(
    () => runAddressProperty({ faults: ['none'], partialCommits: true, testCases: 1000 }),
    /^published checkout addresses match the backend cart$/,
  );
});

// When the connection drops after Commerce commits an address, checkout rejects and never
// refetches, so it shows the old addresses.
test('known gap (lost response): checkout publishes the backend address state after a response is lost', async () => {
  await knownGap(
    () => runAddressProperty({ faults: ['none', 'network-after-commit'], testCases: 1000 }),
    /^published checkout addresses match the backend cart$/,
  );
});

test('known gap (partial address commit): a rejected shipping address with bill-to-shipping keeps checkout in sync', () => knownGap(async () => {
  const backend = createBackend();
  const checkout = await loadCheckout({ fetch: backend.fetch });
  const valid = {
    firstName: 'Ada', lastName: 'Lovelace', street: ['1 Main St'], city: 'Austin', countryCode: 'US', region: 'TX', postcode: '78701', telephone: '555-0100',
  };
  checkout.setBillToShipping(false);
  await checkout.setShippingAddress({ address: valid });
  checkout.setBillToShipping(true);
  await assert.rejects(checkout.setShippingAddress({ address: { ...valid, street: [''] } }));
  const committedBilling = addressFromBackend(backend.cart.billing);
  assert.deepEqual(committedBilling, addressFromBackend(backend.cart.shipping), 'Commerce still copies shipping to billing');
  assert.deepEqual(addressFromModel(checkout.publishedCart().billingAddress), committedBilling, 'checkout shows the committed billing');
}, /^checkout shows the committed billing$/));

// Confirmed against the sandbox: Commerce saves an address whose region text is a number that
// isn't a 32-bit integer, then fails with "Internal server error", so checkout publishes nothing.
test('known gap (saved with server error): checkout shows an address Commerce saved before failing', () => knownGap(async () => {
  const backend = createBackend();
  const checkout = await loadCheckout({ fetch: backend.fetch });
  checkout.setBillToShipping(false);
  await assert.rejects(checkout.setShippingAddress({
    address: {
      firstName: 'Ada', lastName: 'Lovelace', street: ['1 Main St'], city: 'London', countryCode: 'GB', region: '1.5', telephone: '555-0100',
    },
  }), /Internal server error/);
  assert.ok(backend.cart.shipping, 'Commerce saved the address');
  assert.deepEqual(addressFromModel(checkout.publishedCart()?.shippingAddresses?.[0]), addressFromBackend(backend.cart.shipping), 'checkout shows the saved shipping address');
}, /^checkout shows the saved shipping address$/));

// Confirmed against the sandbox: Commerce updates the shipping address in place, and the drop-in
// omits fields the shopper left empty, so a new address keeps the old region and postcode.
test('known gap (stale shipping fields): a new shipping address does not keep fields of the old one', () => knownGap(async () => {
  const backend = createBackend();
  const checkout = await loadCheckout({ fetch: backend.fetch });
  checkout.setBillToShipping(false);
  const person = {
    firstName: 'Ada', lastName: 'Lovelace', street: ['1 Main St'], telephone: '555-0100',
  };
  await checkout.setShippingAddress({
    address: {
      ...person, city: 'Austin', countryCode: 'US', region: 'TX', regionId: 57, postcode: '78701',
    },
  });
  const london = { ...person, city: 'London', countryCode: 'GB' };
  await checkout.setShippingAddress({ address: london });
  assert.deepEqual(addressFromBackend(backend.cart.shipping), {
    ...london, postCode: undefined, region: undefined,
  }, 'Commerce saves the new address as entered');
}, /^Commerce saves the new address as entered$/));

test('resaving the published shipping address preserves the backend address', async () => {
  await hegel.testAsync(async (tc) => {
    const backend = createBackend();
    const checkout = await loadCheckout({ fetch: backend.fetch });
    checkout.setBillToShipping(false);
    await checkout.setShippingAddress({ address: tc.draw(acceptedAddress, 'shipping') });
    const saved = addressFromBackend(backend.cart.shipping);
    const published = checkout.publishedCart().shippingAddresses[0];
    await checkout.setShippingAddress({ address: checkout.addressInputFromModel(published) });
    assert.deepEqual(addressFromBackend(backend.cart.shipping), saved);
  }, settings);
});
