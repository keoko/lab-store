import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  CONFIGURABLE, COUPONS, SKUS, cartFromBackend, cartFromModel, createCartBackend, loadCart,
  pricesFromBackend, pricesFromModel,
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
  return entry;
};

async function settle(state) {
  while (state.backend.held.length > 0) state.backend.deliver(0);
  await Promise.all(state.pending);
  await deliverEvents();
  state.pending = [];
}

function settledCheck({ backend, cart, calls }) {
  // Calls that settle one at a time record their requests; concurrent calls send one each.
  const requestsOf = calls.map(({ requests }, index) => requests ?? [backend.requests[index]]);
  assert.equal(backend.requests.length, requestsOf.flat().length, 'every cart change reaches the backend');
  calls.forEach(({ outcome, label }, index) => {
    assert.ok(requestsOf[index].length > 0, `${label} reaches the backend`);
    const failed = requestsOf[index]
      .some((request) => request.fault !== 'none' || request.errors.length > 0);
    assert.equal(outcome.status === 'rejected', failed, `${label} reports ${outcome.status}, backend ${failed ? 'failed' : 'succeeded'}`);
  });
  const stored = cartFromBackend(backend);
  assert.deepEqual(cartFromModel(cart.publishedCart()), stored, 'the published cart matches the backend cart');
  assert.deepEqual(cartFromModel(cart.persistedCart()), stored, 'the persisted cart matches the backend cart');
  assert.deepEqual(pricesFromModel(cart.publishedCart()), pricesFromBackend(backend), 'the published prices match the backend prices');
}

// Lines the drop-in can update: known to both the shopper's cart and the backend.
const updatableLines = ({ backend, cart }) => {
  const known = new Set((cart.persistedCart()?.items ?? []).map(({ uid }) => uid));
  return backend.lines.filter(({ uid }) => known.has(uid));
};

const optionUIDs = gs.sampledFrom(CONFIGURABLE.values.map(({ uid }) => [uid]));

const couponCodes = [...Object.keys(COUPONS), 'NOT-A-COUPON'];

function cartMachine({
  skus, quantities, faults, removalFaults, coupons, reorder, settleEachCall,
}) {
  const positive = quantities.filter((quantity) => quantity > 0);
  // `requestFaults` holds one fault per request the call may send.
  const run = async (tc, state, label, call, requestFaults = [faults]) => {
    requestFaults.forEach((choices) => state.backend.faults.push(tc.draw(gs.sampledFrom(choices), 'fault')));
    const first = state.backend.requests.length;
    const entry = track(state, label, call);
    if (settleEachCall) {
      await settle(state);
      entry.requests = state.backend.requests.slice(first);
      state.backend.faults.length = 0;
    }
  };
  const rules = {
    add: (tc, state) => {
      const items = tc.draw(gs.arrays(gs.composite((inner) => {
        const sku = inner.draw(gs.sampledFrom(skus), 'sku');
        return {
          sku,
          quantity: inner.draw(gs.sampledFrom(positive), 'quantity'),
          ...(sku === CONFIGURABLE.sku && { optionsUIDs: inner.draw(optionUIDs, 'options') }),
        };
      }), { minSize: 1, maxSize: 2 }), 'items');
      return run(tc, state, `addProductsToCart(${JSON.stringify(items)})`, () => state.cart.addProductsToCart(items));
    },
    updateQuantity: (tc, state) => {
      const lines = updatableLines(state);
      if (lines.length === 0) return undefined;
      const { uid } = tc.draw(gs.sampledFrom(lines), 'line');
      const quantity = tc.draw(gs.sampledFrom(quantities), 'quantity');
      return run(tc, state, `updateProductsFromCart(${uid}→${quantity})`, () => state.cart.updateProductsFromCart([{ uid, quantity }]));
    },
    // The drop-in adds the newly chosen variant, then removes the old line.
    changeOptions: (tc, state) => {
      if (!skus.includes(CONFIGURABLE.sku)) return undefined;
      const lines = updatableLines(state).filter(({ variant }) => variant);
      if (lines.length === 0) return undefined;
      const { uid } = tc.draw(gs.sampledFrom(lines), 'line');
      const quantity = tc.draw(gs.sampledFrom(positive), 'quantity');
      const optionsUIDs = tc.draw(optionUIDs, 'options');
      return run(tc, state, `updateProductsFromCart(${uid}→${quantity}, ${optionsUIDs})`, () => state.cart.updateProductsFromCart([{ uid, quantity, optionsUIDs }]), [faults, removalFaults]);
    },
    applyCoupons: (tc, state) => {
      if (!coupons) return undefined;
      const codes = tc.draw(gs.arrays(gs.sampledFrom(couponCodes), { maxSize: 2 }), 'codes');
      const type = tc.draw(gs.sampledFrom(['APPEND', 'REPLACE']), 'type');
      return run(tc, state, `applyCouponsToCart(${JSON.stringify(codes)}, ${type})`, () => state.cart.applyCouponsToCart(codes, type));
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
  removalFaults = ['none'], coupons = false, reorder = false, settleEachCall = !reorder, mutate,
  testCases = settings.testCases,
}) {
  // Requests of concurrent calls can't be told apart, and an option change sends two.
  assert.ok(settleEachCall || !skus.includes(CONFIGURABLE.sku), 'option changes settle one at a time');
  await hegel.testAsync(async (tc) => {
    const backend = createCartBackend({ maxQuantity, holdResponses: reorder });
    const cart = await loadCart({ fetch: backend.fetch, mutate });
    const state = {
      backend, cart, calls: [], pending: [],
    };
    await hegel.stateful.runAsync(tc, cartMachine({
      skus, quantities, faults, removalFaults, coupons, reorder, settleEachCall,
    }), state, { stepCount: 15 });
    await settle(state);
    settledCheck(state);
  }, { ...settings, testCases });
}

test('cart publishes the backend cart after adds, updates, option changes, coupons, removals and network failures', async () => {
  await runCartProperty({
    skus: [...SKUS, CONFIGURABLE.sku], coupons: true, faults: ['none', 'network-before-commit'],
  });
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

// Changing a configurable line's options adds the new variant, then removes the old line in a
// second request. If that removal fails, Commerce keeps both lines, but the drop-in rejects
// without publishing the cart the add returned.
test('cart publishes the backend cart when the removal of an option change fails', { todo: 'known drop-in gap: option change is not atomic' }, async () => {
  await runCartProperty({
    skus: [...SKUS, CONFIGURABLE.sku], removalFaults: ['none', 'network-before-commit'], testCases: 1000,
  });
});

test('an option change whose removal fails keeps the cart in sync', { todo: 'known drop-in gap: option change is not atomic' }, async () => {
  const [red, blue] = CONFIGURABLE.values;
  const backend = createCartBackend({ maxQuantity: ACCEPTING_LIMIT });
  const cart = await loadCart({ fetch: backend.fetch });
  await cart.addProductsToCart([{ sku: CONFIGURABLE.sku, quantity: 1, optionsUIDs: [red.uid] }]);
  await deliverEvents();
  const [{ uid }] = cart.persistedCart().items;
  backend.faults.push('none', 'network-before-commit');
  const change = { uid, quantity: 1, optionsUIDs: [blue.uid] };
  await assert.rejects(cart.updateProductsFromCart([change]));
  await deliverEvents();
  assert.deepEqual(cartFromBackend(backend).lines, { [red.sku]: 1, [blue.sku]: 1 }, 'Commerce keeps both variants');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromBackend(backend), 'the cart shows both variants');
});
