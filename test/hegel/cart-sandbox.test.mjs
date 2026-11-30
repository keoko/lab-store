// Runs the cart properties against the real ACCS sandbox instead of the in-memory model:
//   HEGEL_SANDBOX=1 node --test test/hegel/cart-sandbox.test.mjs
// Each test case uses a fresh guest cart; no orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { SKUS, cartFromModel, loadCart } from './cart-harness.mjs';
import { deliverEvents } from './dropin-realm.mjs';
import {
  cartFromSandbox, createGuestCart, sandboxEnabled, sandboxFetch, storedCart,
} from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
// Network round trips make generation slow by design.
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 10),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};

// Prices as the shopper sees them.
const pricesFromModel = (cart) => ({
  rows: Object.fromEntries((cart?.items ?? []).map(({ sku, rowTotal }) => [sku, rowTotal?.value])),
  subtotal: cart?.subtotal?.excludingTax?.value ?? 0,
  grandTotal: cart?.total?.includingTax?.value ?? 0,
});
const pricesFromSandbox = (cart) => ({
  rows: Object.fromEntries(cart.itemsV2.items
    .map(({ product, prices }) => [product.sku, prices.row_total.value])),
  subtotal: cart.prices.subtotal_excluding_tax.value,
  grandTotal: cart.prices.grand_total.value,
});

const mutations = (transport) => transport.requests
  .filter(({ operation }) => operation.endsWith('MUTATION'));

async function settledCheck({ transport, cart, calls }) {
  assert.equal(mutations(transport).length, calls.length, 'every cart change reaches Commerce once');
  calls.forEach(({ outcome, label }, index) => {
    const failed = mutations(transport)[index].errors.length > 0;
    assert.equal(outcome.status === 'rejected', failed, `${label} reports ${outcome.status}, Commerce ${failed ? 'failed' : 'succeeded'}`);
  });
  const stored = await storedCart(transport.cartId);
  const prices = pricesFromSandbox(stored);
  const rowSum = Object.values(prices.rows).reduce((sum, value) => sum + value, 0);
  assert.equal(prices.subtotal, rowSum, 'Commerce subtotal equals the sum of row totals');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromSandbox(stored), 'the published cart matches Commerce');
  assert.deepEqual(cartFromModel(cart.persistedCart()), cartFromSandbox(stored), 'the persisted cart matches Commerce');
  assert.deepEqual(pricesFromModel(cart.publishedCart()), prices, 'the published prices match Commerce');
}

const tick = () => new Promise((done) => { setTimeout(done, 10); });

async function settle(state) {
  // A call may reach fetch only after earlier awaits, so keep releasing responses until all finish.
  while (state.calls.some(({ outcome }) => !outcome)) {
    await state.transport.settle(); // eslint-disable-line no-await-in-loop
    await tick(); // eslint-disable-line no-await-in-loop
  }
  await Promise.all(state.pending);
  await deliverEvents();
  state.pending = [];
}

function machine({
  skus, addQuantities, updateQuantities, reorder,
}) {
  const run = async (state, label, call) => {
    const entry = { label };
    state.calls.push(entry);
    state.pending.push(call().then(
      () => { entry.outcome = { status: 'fulfilled' }; },
      (reason) => { entry.outcome = { status: 'rejected', reason }; },
    ));
    if (!reorder) await settle(state);
  };
  const rules = {
    add: (tc, state) => {
      const items = tc.draw(gs.arrays(gs.composite((inner) => ({
        sku: inner.draw(gs.sampledFrom(skus), 'sku'),
        quantity: inner.draw(gs.sampledFrom(addQuantities), 'quantity'),
      })), { minSize: 1, maxSize: 2 }), 'items');
      return run(state, `addProductsToCart(${JSON.stringify(items)})`, () => state.cart.addProductsToCart(items));
    },
    updateQuantity: (tc, state) => {
      const lines = state.cart.persistedCart()?.items ?? [];
      if (reorder || lines.length === 0) return undefined;
      const { uid, sku } = tc.draw(gs.sampledFrom(lines), 'line');
      const quantity = tc.draw(gs.sampledFrom(updateQuantities), 'quantity');
      return run(state, `updateProductsFromCart(${sku}→${quantity})`, () => state.cart.updateProductsFromCart([{ uid, quantity }]));
    },
    settle: async (_tc, state) => {
      await settle(state);
      await settledCheck(state);
    },
  };
  if (reorder) {
    rules.deliverResponse = async (tc, state) => {
      if (state.transport.held.length === 0) return;
      state.transport.deliver(tc.draw(gs.integers({ minValue: 0, maxValue: state.transport.held.length - 1 }), 'response'));
      await Promise.allSettled(state.transport.inFlight);
      await deliverEvents();
    };
  }
  return { rules };
}

async function runSandboxProperty({
  skus = SKUS, addQuantities = [1, 2], updateQuantities = [0, 1], reorder = false,
}) {
  await hegel.testAsync(async (tc) => {
    const transport = sandboxFetch({ holdResponses: reorder });
    transport.cartId = await createGuestCart();
    const cart = await loadCart({ fetch: transport.fetch, cartId: transport.cartId });
    const state = {
      transport, cart, calls: [], pending: [],
    };
    await hegel.stateful.runAsync(tc, machine({
      skus, addQuantities, updateQuantities, reorder,
    }), state, { stepCount: 6 });
    await settle(state);
    await settledCheck(state);
  }, settings);
}

// Adds may exceed the cart limit, which Commerce rejects as a whole; updates only remove
// lines or set them to one, which Commerce always accepts.
test('sandbox: cart and prices match Commerce after adds, removals and rejected adds', { skip }, async () => {
  await runSandboxProperty({});
});

test('sandbox: cart matches Commerce after partial adds and rejected updates', { skip, todo: 'known drop-in gaps: partial add, unsaved update' }, async () => {
  await runSandboxProperty({ skus: [...SKUS, 'NOT-A-SKU'], updateQuantities: [0, 1, 3] });
});

test('sandbox: cart matches Commerce when responses arrive out of order', { skip, todo: 'known drop-in gap: no request ordering' }, async () => {
  await runSandboxProperty({ addQuantities: [1], reorder: true });
});

test('sandbox: a late response for an earlier add does not hide a later one', { skip, todo: 'known drop-in gap: no request ordering' }, async () => {
  const transport = sandboxFetch({ holdResponses: true });
  transport.cartId = await createGuestCart();
  const cart = await loadCart({ fetch: transport.fetch, cartId: transport.cartId });
  const first = cart.addProductsToCart([{ sku: 'ADB150', quantity: 1 }]);
  const second = cart.addProductsToCart([{ sku: 'ADB150', quantity: 1 }]);
  while (transport.held.length < 2) await tick(); // eslint-disable-line no-await-in-loop
  transport.deliver(1);
  await second;
  transport.deliver(0);
  await first;
  await deliverEvents();
  const stored = cartFromSandbox(await storedCart(transport.cartId));
  assert.deepEqual(stored.lines, { ADB150: 2 }, 'Commerce applies both adds');
  assert.deepEqual(cartFromModel(cart.publishedCart()), stored, 'the cart shows both adds');
});
