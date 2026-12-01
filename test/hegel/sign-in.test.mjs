import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  SKUS, cartFromBackend, cartFromModel, createCartBackend, loadCart,
} from './cart-harness.mjs';
import { deliverEvents } from './dropin-realm.mjs';
import { knownGap } from './known-gap.mjs';

const settings = { testCases: Number(process.env.HEGEL_TEST_CASES || 100) };

async function settle(state) {
  while (state.calls.some(({ outcome }) => !outcome) || state.backend.held.length > 0) {
    while (state.backend.held.length > 0) state.backend.deliver(0);
    await deliverEvents(); // eslint-disable-line no-await-in-loop
  }
  // Sign-in work runs in event listeners that tests cannot await; let it finish.
  for (let i = 0; i < 20; i += 1) await deliverEvents(); // eslint-disable-line no-await-in-loop
}

function settledCheck({ backend, cart, calls }) {
  calls.forEach(({ outcome, label }, index) => {
    const failed = backend.requests[index].errors.length > 0;
    assert.equal(outcome.status === 'rejected', failed, `${label} reports ${outcome.status}, backend ${failed ? 'failed' : 'succeeded'}`);
  });
  const shopperCart = cartFromBackend(backend);
  assert.deepEqual(cartFromModel(cart.publishedCart()), shopperCart, 'the published cart is the shopper\'s Commerce cart');
  assert.deepEqual(cartFromModel(cart.persistedCart()), shopperCart, 'the persisted cart is the shopper\'s Commerce cart');
  if (!backend.signedIn) return;
  assert.equal(cart.state.authenticated, true, 'the cart still treats the shopper as signed in');
  assert.equal(cart.state.cartId, 'customer-cart', 'the cart uses the customer cart');
  const stranded = [...backend.carts]
    .filter(([, { customer, active, lines }]) => !customer && active && lines.length > 0);
  assert.deepEqual(stranded.map(([id]) => id), [], 'guest items reach the customer cart');
}

const machine = {
  rules: {
    add: (tc, state) => {
      const sku = tc.draw(gs.sampledFrom(SKUS), 'sku');
      const entry = { label: `addProductsToCart(${sku})` };
      state.calls.push(entry);
      state.cart.addProductsToCart([{ sku, quantity: 1 }]).then(
        () => { entry.outcome = { status: 'fulfilled' }; },
        (reason) => { entry.outcome = { status: 'rejected', reason }; },
      );
    },
    updateQuantity: (tc, state) => {
      const lines = state.cart.persistedCart()?.items ?? [];
      if (lines.length === 0) return;
      const { uid, sku } = tc.draw(gs.sampledFrom(lines), 'line');
      const quantity = tc.draw(gs.sampledFrom([0, 2]), 'quantity');
      const entry = { label: `updateProductsFromCart(${sku}→${quantity})` };
      state.calls.push(entry);
      state.cart.updateProductsFromCart([{ uid, quantity }]).then(
        () => { entry.outcome = { status: 'fulfilled' }; },
        (reason) => { entry.outcome = { status: 'rejected', reason }; },
      );
    },
    signIn: (_tc, state) => {
      if (state.backend.signedIn) return;
      state.backend.signedIn = true;
      state.cart.signIn();
    },
    wait: async () => { await deliverEvents(); },
    settle: async (_tc, state) => {
      await settle(state);
      settledCheck(state);
    },
  },
};

async function runSignInProperty({ concurrent, mutate }) {
  await hegel.testAsync(async (tc) => {
    const customerLines = tc.draw(gs.arrays(gs.composite((inner) => ({
      sku: inner.draw(gs.sampledFrom(SKUS), 'sku'), quantity: 1,
    })), { maxSize: 1 }), 'customerCart');
    const backend = createCartBackend({ maxQuantity: 1000, customerLines });
    const cart = await loadCart({ fetch: backend.fetch, mutate });
    const state = { backend, cart, calls: [] };
    const rules = concurrent ? machine.rules : Object.fromEntries(Object.entries(machine.rules)
      .map(([name, rule]) => [name, async (innerTc, innerState) => {
        await rule(innerTc, innerState);
        await settle(innerState);
      }]));
    await hegel.stateful.runAsync(tc, { rules }, state, { stepCount: 10 });
    await settle(state);
    settledCheck(state);
  }, settings);
}

test('signing in merges the guest cart and keeps the cart in sync', async () => {
  await runSignInProperty({ concurrent: false });
});

test('the sign-in property detects a sign-in that skips the merge', async () => {
  const skipMerge = (url, text) => (url.pathname.endsWith('/storefront-cart/api.js')
    ? text.replace('!e||t.id===e?t:', '!0?t:')
    : text);
  await assert.rejects(
    runSignInProperty({ concurrent: false, mutate: skipMerge }),
    assert.AssertionError,
  );
});

// Commerce rejects guest-cart requests that carry the new customer token. A cart change
// made before the drop-in switches to the customer cart is rejected as unauthorized, so the
// drop-in resets the cart: the change resolves as if it succeeded, and the guest cart is
// never merged.
test('known gap (sign-in race): signing in while cart changes are in flight keeps the cart in sync', async () => {
  await knownGap(() => runSignInProperty({ concurrent: true }), /reports fulfilled, backend failed$/);
});

test('known gap (sign-in race): adding a product right after signing in keeps the guest items', () => knownGap(async () => {
  const backend = createCartBackend({ maxQuantity: 1000, customerLines: [{ sku: 'ADB150', quantity: 1 }] });
  const cart = await loadCart({ fetch: backend.fetch });
  await cart.addProductsToCart([{ sku: 'ADB174', quantity: 1 }]);
  backend.signedIn = true;
  cart.signIn();
  const added = cart.addProductsToCart([{ sku: 'ADB174', quantity: 1 }]);
  await settle({ backend, calls: [] });
  assert.notEqual(await added.catch(() => 'rejected'), null, 'the add either succeeds or reports an error');
  assert.equal(backend.carts.get('cart-1').active, false, 'the guest cart is merged');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromBackend(backend), 'the cart shows the customer cart');
}, /^the add either succeeds or reports an error$/));
