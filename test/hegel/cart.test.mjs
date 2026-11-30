import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  SKUS, cartFromBackend, cartFromModel, createCartBackend, loadCart,
} from './cart-harness.mjs';
import { deliverEvents } from './dropin-realm.mjs';

const settings = { testCases: Number(process.env.HEGEL_TEST_CASES || 100) };
const ACCEPTING_LIMIT = 1000;

const track = (state, label, call) => {
  const entry = { label };
  state.calls.push(entry);
  state.pending.push(call().then(
    () => { entry.outcome = { status: 'fulfilled' }; },
    (reason) => { entry.outcome = { status: 'rejected', reason }; },
  ));
};

async function settle(state) {
  while (state.backend.held.length > 0) state.backend.deliver(0);
  await Promise.all(state.pending);
  await deliverEvents();
  state.pending = [];
}

function settledCheck({ backend, cart, calls }) {
  assert.equal(backend.requests.length, calls.length, 'every cart change reaches the backend once');
  calls.forEach(({ outcome, label }, index) => {
    const request = backend.requests[index];
    const failed = request.fault !== 'none' || request.errors.length > 0;
    assert.equal(outcome.status === 'rejected', failed, `${label} reports ${outcome.status}, backend ${failed ? 'failed' : 'succeeded'}`);
  });
  const stored = cartFromBackend(backend);
  assert.deepEqual(cartFromModel(cart.publishedCart()), stored, 'the published cart matches the backend cart');
  assert.deepEqual(cartFromModel(cart.persistedCart()), stored, 'the persisted cart matches the backend cart');
}

// Lines the drop-in can update: known to both the shopper's cart and the backend.
const updatableLines = ({ backend, cart }) => {
  const known = new Set((cart.persistedCart()?.items ?? []).map(({ uid }) => uid));
  return backend.lines.filter(({ uid }) => known.has(uid));
};

function cartMachine({
  skus, quantities, faults, reorder, settleEachCall,
}) {
  const run = async (tc, state, label, call) => {
    state.backend.faults.push(tc.draw(gs.sampledFrom(faults), 'fault'));
    track(state, label, call);
    if (settleEachCall) await settle(state);
  };
  const rules = {
    add: (tc, state) => {
      const items = tc.draw(gs.arrays(gs.composite((inner) => ({
        sku: inner.draw(gs.sampledFrom(skus), 'sku'),
        quantity: inner.draw(gs.sampledFrom(quantities.filter((quantity) => quantity > 0)), 'quantity'),
      })), { minSize: 1, maxSize: 2 }), 'items');
      return run(tc, state, `addProductsToCart(${JSON.stringify(items)})`, () => state.cart.addProductsToCart(items));
    },
    updateQuantity: (tc, state) => {
      const lines = updatableLines(state);
      if (lines.length === 0) return undefined;
      const { uid } = tc.draw(gs.sampledFrom(lines), 'line');
      const quantity = tc.draw(gs.sampledFrom(quantities), 'quantity');
      return run(tc, state, `updateProductsFromCart(${uid}→${quantity})`, () => state.cart.updateProductsFromCart([{ uid, quantity }]));
    },
    settle: async (_tc, state) => {
      await settle(state);
      settledCheck(state);
    },
  };
  if (reorder) {
    rules.deliverResponse = async (tc, state) => {
      if (state.backend.held.length === 0) return;
      state.backend.deliver(tc.draw(gs.integers({ minValue: 0, maxValue: state.backend.held.length - 1 }), 'response'));
      await deliverEvents();
    };
  }
  return { rules };
}

async function runCartProperty({
  maxQuantity = ACCEPTING_LIMIT, skus = SKUS, quantities = [0, 1, 2], faults = ['none'],
  reorder = false, settleEachCall = !reorder, mutate, testCases = settings.testCases,
}) {
  await hegel.testAsync(async (tc) => {
    const backend = createCartBackend({ maxQuantity, holdResponses: reorder });
    const cart = await loadCart({ fetch: backend.fetch, mutate });
    const state = {
      backend, cart, calls: [], pending: [],
    };
    await hegel.stateful.runAsync(tc, cartMachine({
      skus, quantities, faults, reorder, settleEachCall,
    }), state, { stepCount: 15 });
    await settle(state);
    settledCheck(state);
  }, { ...settings, testCases });
}

test('cart publishes the backend cart after accepted adds, updates, removals and network failures', async () => {
  await runCartProperty({ faults: ['none', 'network-before-commit'] });
});

test('the cart property detects an add that publishes the previous cart', async () => {
  const stalePublish = (url, text) => (url.pathname.endsWith('/storefront-cart/api.js')
    ? text.replace('f.emit("cart/data",o),o){const _=o.items.filter(a=>!u.some(d=>d.sku', 'f.emit("cart/data",i),o){const _=o.items.filter(a=>!u.some(d=>d.sku')
    : text);
  await assert.rejects(runCartProperty({ mutate: stalePublish }), assert.AssertionError);
});

// Confirmed against the sandbox: Commerce saves the valid items of an add and reports the
// rest in `user_errors`, and rolls back a rejected update while echoing the requested
// quantities. The drop-in publishes nothing after the first and the unsaved cart after the second.
test('cart publishes the backend cart after rejected adds and updates', { todo: 'known drop-in gaps: partial add, unsaved update' }, async () => {
  await runCartProperty({
    maxQuantity: 3, skus: [...SKUS, 'NOT-A-SKU'], quantities: [0, 1, 3], testCases: 1000,
  });
});

// Different lines update concurrently in the UI, and the drop-in publishes whichever
// response arrives last.
test('cart publishes the backend cart when responses arrive out of order', { todo: 'known drop-in gap: no request ordering' }, async () => {
  await runCartProperty({ reorder: true, testCases: 1000 });
});

test('an add with an unknown SKU keeps the cart in sync', { todo: 'known drop-in gap: partial add' }, async () => {
  const backend = createCartBackend();
  const cart = await loadCart({ fetch: backend.fetch });
  await assert.rejects(cart.addProductsToCart([{ sku: 'ADB174', quantity: 2 }, { sku: 'NOT-A-SKU', quantity: 1 }]));
  await deliverEvents();
  assert.deepEqual(cartFromBackend(backend).lines, { ADB174: 2 }, 'Commerce saves the valid item');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromBackend(backend), 'the cart shows the saved item');
});

test('a quantity over the cart limit keeps the cart in sync', { todo: 'known drop-in gap: unsaved update' }, async () => {
  const backend = createCartBackend({ maxQuantity: 3 });
  const cart = await loadCart({ fetch: backend.fetch });
  await cart.addProductsToCart([{ sku: 'ADB150', quantity: 1 }]);
  await deliverEvents();
  const [{ uid }] = cart.persistedCart().items;
  await assert.rejects(cart.updateProductsFromCart([{ uid, quantity: 5 }]), /maximum amount of items/);
  await deliverEvents();
  assert.deepEqual(cartFromBackend(backend).lines, { ADB150: 1 }, 'Commerce keeps the saved quantity');
  assert.deepEqual(cartFromModel(cart.persistedCart()), cartFromBackend(backend), 'the next update starts from the saved quantity');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromBackend(backend), 'the cart shows the saved quantity');
});
