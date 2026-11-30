// Runs the cart and checkout drop-ins together, as on the checkout page, against the ACCS sandbox:
//   HEGEL_SANDBOX=1 node --test test/hegel/cart-checkout-sandbox.test.mjs
// Each test case uses a fresh guest cart; no orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { SKUS, cartFromModel } from './cart-harness.mjs';
import { deliverEvents, loadDropin } from './dropin-realm.mjs';
import {
  cartFromSandbox, createGuestCart, sandboxEnabled, sandboxFetch, storedCart,
} from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 10),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};

const ADDRESSES = {
  Austin: {
    firstName: 'Ada', lastName: 'Lovelace', street: ['1 Main St'], city: 'Austin', region: 'TX', postcode: '78701', countryCode: 'US', telephone: '5550100',
  },
  Sacramento: {
    firstName: 'Grace', lastName: 'Hopper', street: ['2 Oak Ave'], city: 'Sacramento', region: 'CA', postcode: '95814', countryCode: 'US', telephone: '5550101',
  },
};

// Both drop-ins share one realm, so they share the event bus as on a storefront page.
async function loadCartAndCheckout(transport) {
  const { api: cart, load } = loadDropin('storefront-cart/api.js', { fetch: transport.fetch });
  const checkout = load('storefront-checkout/api.js');
  const { events } = load('tools/event-bus.js');
  [cart, checkout].forEach((api) => api.setEndpoint('https://commerce.test/graphql'));
  cart.config.setConfig({ disableGuestCart: false });
  cart.initialize.listeners();
  await checkout.initialize.init({});
  checkout.initialize.listeners(checkout.config.getConfig());
  cart.s.cartId = transport.cartId;
  events.emit('cart/initialized', await cart.refreshCart());
  return {
    addProductsToCart: cart.addProductsToCart,
    updateProductsFromCart: cart.updateProductsFromCart,
    setShippingAddress: (address) => checkout.setShippingAddress({ address }),
    publishedCart: () => events.lastPayload('cart/data') ?? null,
    // The cart the checkout page renders: addresses and shipping rates.
    checkoutCart: () => checkout.a() ?? null,
  };
}

const shippingFromCheckout = (cart) => {
  const address = cart?.shippingAddresses?.[0];
  if (!address) return null;
  const rates = Object.fromEntries((address.availableShippingMethods ?? [])
    .map(({ carrier, amount }) => [carrier.code, amount.value]));
  return { city: address.city, rates };
};
const shippingFromSandbox = (cart) => {
  const address = cart.shipping_addresses[0];
  if (!address) return null;
  const rates = Object.fromEntries(address.available_shipping_methods
    .map(({ carrier_code: carrier, amount }) => [carrier, amount.value]));
  return { city: address.city, rates };
};

async function settledCheck({ transport, page }) {
  const stored = await storedCart(transport.cartId);
  assert.deepEqual(cartFromModel(page.publishedCart()), cartFromSandbox(stored), 'the cart matches Commerce');
  assert.equal(page.checkoutCart()?.isEmpty ?? true, stored.total_quantity === 0, 'checkout knows whether the cart is empty');
  assert.deepEqual(shippingFromCheckout(page.checkoutCart()), shippingFromSandbox(stored), 'checkout shows the Commerce shipping address and rates');
}

const tick = () => new Promise((done) => { setTimeout(done, 10); });

async function settle(state) {
  // Listener chains (cart/updated → checkout getCart → checkout/updated → cart refresh) send
  // requests after earlier ones finish, so keep releasing responses until the page is quiet.
  for (let quiet = 0; quiet < 3;) {
    const before = state.transport.requests.length;
    // A pending call may send its next request only after an earlier response, so deliver
    // responses rather than waiting on the calls themselves.
    await state.transport.settle(); // eslint-disable-line no-await-in-loop
    await deliverEvents(); // eslint-disable-line no-await-in-loop
    await tick(); // eslint-disable-line no-await-in-loop
    const done = state.pending.every((call) => call.done);
    quiet = done && state.transport.requests.length === before && state.transport.held.length === 0
      ? quiet + 1 : 0;
  }
  state.pending = [];
}

function machine() {
  const run = async (state, call) => {
    // A rejected change is fine here; the check is that the page agrees with Commerce after it.
    const pending = call().catch(() => {}).finally(() => { pending.done = true; });
    state.pending.push(pending);
    await settle(state);
  };
  const rules = {
    add: (tc, state) => {
      const sku = tc.draw(gs.sampledFrom(SKUS), 'sku');
      return run(state, () => state.page.addProductsToCart([{ sku, quantity: 1 }]));
    },
    removeLine: (tc, state) => {
      const lines = state.page.publishedCart()?.items ?? [];
      if (lines.length === 0) return undefined;
      const { uid } = tc.draw(gs.sampledFrom(lines), 'line');
      return run(state, () => state.page.updateProductsFromCart([{ uid, quantity: 0 }]));
    },
    setShippingAddress: (tc, state) => {
      const city = tc.draw(gs.sampledFrom(Object.keys(ADDRESSES)), 'city');
      return run(state, () => state.page.setShippingAddress(ADDRESSES[city]));
    },
    settle: async (_tc, state) => {
      await settle(state);
      await settledCheck(state);
    },
  };
  return { rules };
}

// Random reordering rarely produces the one order that exposes the stale-refresh gap below,
// and a later cart refresh hides cart-side reordering on this page, so this property runs
// requests in order; the gap has its own deterministic test.
async function runPageProperty() {
  await hegel.testAsync(async (tc) => {
    const transport = sandboxFetch();
    transport.cartId = await createGuestCart();
    const state = { transport, pending: [] };
    state.page = await loadCartAndCheckout(transport);
    await settle(state);
    await hegel.stateful.runAsync(tc, machine(), state, { stepCount: 6 });
    await settle(state);
    await settledCheck(state);
  }, settings);
}

test('sandbox: cart and checkout match Commerce after cart changes and address changes', { skip }, async () => {
  await runPageProperty();
});

test('sandbox: a stale checkout refresh does not hide a newer shipping address', { skip, todo: 'known drop-in gap: checkout refreshes are not ordered with updates' }, async () => {
  const transport = sandboxFetch({ holdResponses: true, hold: () => true });
  transport.cartId = await createGuestCart();
  const state = { transport, pending: [] };
  const { hold } = transport;
  transport.hold = () => false;
  state.page = await loadCartAndCheckout(transport);
  await state.page.addProductsToCart([{ sku: 'ADB150', quantity: 1 }]);
  await settle(state);
  transport.hold = hold;
  const waitFor = async (operation) => {
    while (transport.heldIndex(operation) < 0) await tick(); // eslint-disable-line no-await-in-loop
    return transport.heldIndex(operation);
  };
  // A cart change makes checkout refresh its cart; the address is set while that refresh is slow.
  const track = (call) => {
    const pending = call.catch(() => {}).finally(() => { pending.done = true; });
    state.pending.push(pending);
  };
  track(state.page.addProductsToCart([{ sku: 'ADB174', quantity: 1 }]));
  transport.deliver(await waitFor('ADD_PRODUCTS_TO_CART_MUTATION'));
  await waitFor('getCart');
  track(state.page.setShippingAddress(ADDRESSES.Austin));
  transport.deliver(await waitFor('setShippingAddressOnCartAndUseAsBilling'));
  await Promise.allSettled(state.pending);
  await deliverEvents();
  transport.deliver(transport.heldIndex('getCart'));
  await settle(state);
  assert.equal(shippingFromSandbox(await storedCart(transport.cartId))?.city, 'Austin', 'Commerce saves the address');
  await settledCheck(state);
});
