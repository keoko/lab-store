import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  CONFIGURABLE, COUPONS, MAX_LINE_QUANTITY, SKUS, cartFromBackend, cartFromModel,
  createCartBackend, loadCart,
  pricesFromBackend, pricesFromModel, salableOptions, selectedOptions,
} from './cart-harness.mjs';
import { deliverEvents } from './dropin-realm.mjs';
import { detects, knownGap } from './known-gap.mjs';
import { track } from './calls.mjs';

const PUBLISHED = /^the published cart matches the backend cart$/;
const settings = { testCases: Number(process.env.HEGEL_TEST_CASES || 100) };
const OVER = MAX_LINE_QUANTITY + 1;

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
  calls.forEach(({ outcome, label, removedLine }, index) => {
    if (removedLine) {
      assert.deepEqual([requestsOf[index].length, outcome.status], [0, 'rejected'], `${label} rejects a removed line without a request`);
      return;
    }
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

// Both coupons are checked against the sandbox (cart-model.test.mjs).
const COUPON_CODES = [...Object.keys(COUPONS), '10-off', 'NOT-A-COUPON'];

function cartMachine({
  skus, quantities, faults, removalFaults, couponCodes, reorder, settleEachCall,
  addsOverMaximum, updatesOverMaximum, addOptions = salableOptions,
}) {
  // An add item past the line maximum is skipped while the rest of the add is saved (the
  // partial-add gap). Unless `addsOverMaximum` and `updatesOverMaximum`, quantities stay
  // within it.
  const within = (over) => quantities
    .filter((quantity) => over || quantity <= MAX_LINE_QUANTITY);
  const positive = within(addsOverMaximum).filter((quantity) => quantity > 0);
  const updates = within(updatesOverMaximum);
  // `requestFaults` holds one fault per request the call may send.
  const run = async (tc, state, label, call, requestFaults = [faults]) => {
    requestFaults.forEach((choices) => state.backend.faults.push(tc.draw(gs.sampledFrom(choices), 'fault')));
    const first = state.backend.requests.length;
    const { entry, settled } = track(state.calls, label, call());
    state.pending.push(settled);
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
          ...(sku === CONFIGURABLE.sku && { optionsUIDs: inner.draw(addOptions, 'options') }),
        };
      }), { minSize: 1, maxSize: 2 }), 'items');
      return run(tc, state, `addProductsToCart(${JSON.stringify(items)})`, () => state.cart.addProductsToCart(items));
    },
    updateQuantity: (tc, state) => {
      // Lines removed earlier stand for a stale UI, such as a double-clicked remove.
      // Only when calls settle one at a time, so the cart has caught up with the removal.
      const stored = new Set(state.backend.lines.map(({ uid }) => uid));
      state.backend.lines.forEach((line) => state.seenLines.set(line.uid, line));
      const removed = !settleEachCall ? [] : [...state.seenLines.values()]
        .filter(({ uid }) => !stored.has(uid))
        .map((line) => ({ ...line, quantity: 0, removed: true }));
      const lines = [...updatableLines(state), ...removed];
      if (lines.length === 0) return undefined;
      const line = tc.draw(gs.sampledFrom(lines), 'line');
      // One update can change a second current line; Commerce applies them in order.
      const others = line.removed ? []
        : updatableLines(state).filter(({ uid }) => uid !== line.uid);
      const second = others.length > 0 && tc.draw(gs.booleans(), 'second line')
        ? [tc.draw(gs.sampledFrom(others), 'second')] : [];
      const items = [line, ...second]
        .map(({ uid }) => ({ uid, quantity: tc.draw(gs.sampledFrom(updates), 'quantity') }));
      const label = items.map(({ uid, quantity }) => `${uid}→${quantity}`).join(', ');
      const done = run(tc, state, `updateProductsFromCart(${label})`, () => state.cart.updateProductsFromCart(items));
      if (line.removed) state.calls.at(-1).removedLine = true;
      return done;
    },
    // The drop-in adds the newly chosen variant, then removes the old line.
    changeOptions: (tc, state) => {
      if (!skus.includes(CONFIGURABLE.sku)) return undefined;
      const lines = updatableLines(state).filter(({ variant }) => variant);
      if (lines.length === 0) return undefined;
      const line = tc.draw(gs.sampledFrom(lines), 'line');
      const { uid } = line;
      const quantity = tc.draw(gs.sampledFrom(updates.filter((value) => value > 0)), 'quantity');
      const optionsUIDs = tc.draw(selectedOptions, 'options');
      return run(tc, state, `updateProductsFromCart(${uid}→${quantity}, ${optionsUIDs})`, () => state.cart.updateProductsFromCart([{ uid, quantity, optionsUIDs }]), [faults, removalFaults]);
    },
    applyCoupons: (tc, state) => {
      if (couponCodes.length === 0) return undefined;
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
  skus = SKUS, quantities = [0, 1, 2], faults = ['none'],
  removalFaults = ['none'], couponCodes = [], reorder = false, settleEachCall = !reorder, mutate,
  addsOverMaximum = false, updatesOverMaximum = false, addOptions, testCases = settings.testCases,
}) {
  // Requests of concurrent calls can't be told apart, and an option change sends two.
  assert.ok(settleEachCall || !skus.includes(CONFIGURABLE.sku), 'option changes settle one at a time');
  await hegel.testAsync(async (tc) => {
    const backend = createCartBackend({ holdResponses: reorder });
    const cart = await loadCart({ fetch: backend.fetch, mutate });
    const state = {
      backend, cart, calls: [], pending: [], seenLines: new Map(),
    };
    await hegel.stateful.runAsync(tc, cartMachine({
      skus,
      quantities,
      faults,
      removalFaults,
      couponCodes,
      reorder,
      settleEachCall,
      addsOverMaximum,
      updatesOverMaximum,
      addOptions,
    }), state, { stepCount: 15 });
    await settle(state);
    settledCheck(state);
  }, { ...settings, testCases });
}

// Uses only behavior checked against the sandbox. An add of a single item past the line
// maximum fails and saves nothing; mixed with valid items it is a partial add (gap below).
// The removal of an option change doesn't fail here (see the option-change gap below).
test('cart publishes the backend cart after adds, updates, option changes, coupons, removals and network failures', async () => {
  await runCartProperty({
    skus: [...SKUS, CONFIGURABLE.sku],
    quantities: [0, 1, 2, 3],
    couponCodes: COUPON_CODES,
    faults: ['none', 'network-before-commit'],
  });
});

test('the cart property detects an add that publishes the previous cart', async () => {
  const stalePublish = (url, text) => (url.pathname.endsWith('/storefront-cart/api.js')
    ? text.replace('f.emit("cart/data",o),o){const _=o.items.filter(a=>!u.some(d=>d.sku', 'f.emit("cart/data",i),o){const _=o.items.filter(a=>!u.some(d=>d.sku')
    : text);
  await detects(() => runCartProperty({ mutate: stalePublish }), PUBLISHED);
});

// Confirmed against the sandbox: Commerce saves the valid items of an add and reports the
// rest in `user_errors`, but the drop-in publishes nothing.
test('known gap (partial add): cart publishes the backend cart after adds with unknown SKUs', async () => {
  await knownGap(() => runCartProperty({ skus: [...SKUS, 'NOT-A-SKU'], testCases: 1000 }), PUBLISHED);
});

// Commerce also skips an item that would take its line past the maximum.
test('known gap (partial add): cart publishes the backend cart after adds past the line maximum', async () => {
  await knownGap(() => runCartProperty({
    quantities: [0, 1, OVER], addsOverMaximum: true, testCases: 1000,
  }), PUBLISHED);
});

// Commerce also rejects a configurable item whose options pick no in-stock variant.
test('known gap (partial add): cart publishes the backend cart after adds with unsalable options', async () => {
  await knownGap(() => runCartProperty({
    skus: [...SKUS, CONFIGURABLE.sku], addOptions: selectedOptions, testCases: 1000,
  }), PUBLISHED);
});

// Commerce rejects an update with a line past the maximum and saves nothing, but its response
// shows the lines before that one as requested, and the drop-in publishes that cart.
test('known gap (unsaved update): cart publishes the backend cart after updates past the line maximum', async () => {
  await knownGap(() => runCartProperty({
    quantities: [0, 1, OVER], updatesOverMaximum: true, testCases: 1000,
  }), PUBLISHED);
});

// When the connection drops after Commerce commits a change, the drop-in rejects and never
// refetches, so it shows the old cart until the next successful change.
test('known gap (lost response): cart publishes the backend cart after a response is lost', async () => {
  await knownGap(() => runCartProperty({
    couponCodes: COUPON_CODES, faults: ['none', 'network-after-commit'], testCases: 1000,
  }), PUBLISHED);
});

// Different lines update concurrently in the UI, and the drop-in publishes whichever
// response arrives last.
test('known gap (no request ordering): cart publishes the backend cart when responses arrive out of order', async () => {
  await knownGap(() => runCartProperty({ reorder: true, testCases: 1000 }), PUBLISHED);
});

test('known gap (partial add): an add with an unknown SKU keeps the cart in sync', () => knownGap(async () => {
  const backend = createCartBackend();
  const cart = await loadCart({ fetch: backend.fetch });
  await assert.rejects(cart.addProductsToCart([{ sku: 'ADB174', quantity: 2 }, { sku: 'NOT-A-SKU', quantity: 1 }]));
  await deliverEvents();
  assert.deepEqual(cartFromBackend(backend).lines, { ADB174: 2 }, 'Commerce saves the valid item');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromBackend(backend), 'the cart shows the saved item');
}, /^the cart shows the saved item$/));

test('known gap (unsaved update): an update with a line past the maximum keeps the cart in sync', () => knownGap(async () => {
  const backend = createCartBackend();
  const cart = await loadCart({ fetch: backend.fetch });
  await cart.addProductsToCart([{ sku: 'ADB150', quantity: 1 }, { sku: 'ADB174', quantity: 1 }]);
  await deliverEvents();
  const [first, second] = cart.persistedCart().items;
  const update = [{ uid: first.uid, quantity: 2 }, { uid: second.uid, quantity: OVER }];
  await assert.rejects(cart.updateProductsFromCart(update), /maximum qty allowed/);
  await deliverEvents();
  assert.deepEqual(cartFromBackend(backend).lines, { ADB150: 1, ADB174: 1 }, 'Commerce keeps the saved quantities');
  assert.deepEqual(cartFromModel(cart.persistedCart()), cartFromBackend(backend), 'the next update starts from the saved quantity');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromBackend(backend), 'the cart shows the saved quantity');
}, /^the next update starts from the saved quantity$/));

// Changing a configurable line's options adds the new variant, then removes the old line in a
// second request. If that removal fails, Commerce keeps both lines, but the drop-in rejects
// without publishing the cart the add returned.
test('known gap (option change not atomic): cart publishes the backend cart when the removal of an option change fails', async () => {
  await knownGap(() => runCartProperty({
    skus: [...SKUS, CONFIGURABLE.sku], removalFaults: ['none', 'network-before-commit'], testCases: 1000,
  }), PUBLISHED);
});

test('known gap (option change not atomic): an option change whose removal fails keeps the cart in sync', () => knownGap(async () => {
  const [red, blue] = CONFIGURABLE.variants;
  const backend = createCartBackend();
  const cart = await loadCart({ fetch: backend.fetch });
  await cart.addProductsToCart([
    { sku: CONFIGURABLE.sku, quantity: 1, optionsUIDs: red.selections },
  ]);
  await deliverEvents();
  const [{ uid }] = cart.persistedCart().items;
  backend.faults.push('none', 'network-before-commit');
  const change = { uid, quantity: 1, optionsUIDs: blue.selections };
  await assert.rejects(cart.updateProductsFromCart([change]));
  await deliverEvents();
  assert.deepEqual(cartFromBackend(backend).lines, { [red.sku]: 1, [blue.sku]: 1 }, 'Commerce keeps both variants');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromBackend(backend), 'the cart shows both variants');
}, /^the cart shows both variants$/));
