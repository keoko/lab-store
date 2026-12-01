// Checks the in-memory cart backend against the ACCS sandbox: the same random sequence of cart
// mutations goes to both, and their responses and stored carts must agree.
//   HEGEL_SANDBOX=1 node --test test/hegel/cart-model.test.mjs
// Each test case uses a fresh guest cart; no orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  CONFIGURABLE, SKUS, createCartBackend, selectedOptions,
} from './cart-harness.mjs';
import {
  createGuestCart, gql, lineSku, sandboxEnabled, storedCart,
} from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 15),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};

const CART_FIELDS = `itemsV2 { items {
    uid quantity product { sku } prices { total_item_discount { value } }
    ... on ConfigurableCartItem { configured_variant { sku } }
  } }
  applied_coupons { code }
  prices { grand_total { value } discounts { label amount { value } } }`;
const CART = `cart { ${CART_FIELDS} }`;
const ADD = `mutation ($cartId: String!, $cartItems: [CartItemInput!]!) {
  addProductsToCart(cartId: $cartId, cartItems: $cartItems) { ${CART} user_errors { code message } }
}`;
const APPLY = `mutation ($cartId: String!, $couponCodes: [String!]!, $type: ApplyCouponsStrategy!) {
  applyCouponsToCart(input: { cart_id: $cartId, coupon_codes: $couponCodes, type: $type }) { ${CART} }
}`;
const UPDATE = `mutation ($cartId: String!, $cartItems: [CartItemUpdateInput!]!) {
  updateCartItems(input: { cart_id: $cartId, cart_items: $cartItems }) { ${CART} errors { code message } }
}`;

const MUTATIONS = {
  ADD: ['addProductsToCart', ADD, 'ADD_PRODUCTS_TO_CART_MUTATION'],
  UPDATE: ['updateCartItems', UPDATE, 'UPDATE_PRODUCTS_FROM_CART_MUTATION'],
  APPLY: ['applyCouponsToCart', APPLY, 'APPLY_COUPONS_TO_CART_MUTATION'],
};

// What both sides must agree on; uids differ, so lines are keyed by SKU, or variant SKU.
const linesOf = (cart) => Object.fromEntries((cart?.itemsV2?.items ?? [])
  .map((item) => [lineSku(item), item.quantity]));
const pricesOf = (cart) => ({
  coupons: cart.applied_coupons?.map(({ code }) => code) ?? null,
  lineDiscounts: Object.fromEntries(cart.itemsV2.items
    .map((item) => [lineSku(item), item.prices.total_item_discount.value])),
  discounts: cart.prices.discounts?.map(({ label, amount }) => ({ label, amount: amount.value }))
    ?? null,
  grandTotal: cart.prices.grand_total.value,
});
const outcome = (field, { data, errors }) => ({
  error: errors?.map(({ message, extensions }) => ({ message, category: extensions?.category }))
    ?? null,
  userErrors: (data?.[field]?.user_errors ?? data?.[field]?.errors ?? [])
    .map(({ code, message }) => ({ code, message })),
  responseLines: data?.[field] ? linesOf(data[field].cart) : null,
  responsePrices: data?.[field] ? pricesOf(data[field].cart) : null,
});

function sides() {
  const backend = createCartBackend();
  const model = {
    send: async (operation, variables) => (await backend.fetch('https://commerce.test/graphql', {
      method: 'POST',
      body: JSON.stringify({ query: `mutation ${MUTATIONS[operation][2]}`, variables: { ...variables, cartId: 'cart-1' } }),
    })).json(),
    uidOf: (sku) => backend.carts.get('cart-1').lines.find((line) => line.sku === sku)?.uid,
    stored: async () => Object.fromEntries(backend.carts.get('cart-1').lines
      .map(({ sku, quantity }) => [sku, quantity])),
    storedPrices: async () => pricesOf(backend.cartJson()),
  };
  const sandbox = {
    lines: [],
    send: async (operation, variables) => {
      const [field, query] = MUTATIONS[operation];
      const body = await gql(query, { ...variables, cartId: sandbox.cartId });
      // Track uids from responses that Commerce saved.
      if (body.data?.[field] && !body.data[field].errors?.length) {
        sandbox.lines = body.data[field].cart.itemsV2.items;
      }
      return body;
    },
    uidOf: (sku) => sandbox.lines.find((item) => lineSku(item) === sku)?.uid,
    stored: async () => linesOf(await storedCart(sandbox.cartId)),
    storedPrices: async () => pricesOf((await gql(
      `query ($cartId: String!) { cart(cart_id: $cartId) { ${CART_FIELDS} } }`,
      { cartId: sandbox.cartId },
    )).data.cart),
  };
  return { model, sandbox };
}

const rules = {
  add: async (tc, state) => {
    const cartItems = tc.draw(gs.arrays(gs.composite((inner) => {
      const sku = inner.draw(gs.oneOf(gs.sampledFrom([...SKUS, 'NOT-A-SKU']), gs.just(CONFIGURABLE.sku)), 'sku');
      return {
        sku,
        quantity: inner.draw(gs.integers({ minValue: 1, maxValue: 3 }), 'quantity'),
        ...(sku === CONFIGURABLE.sku && { selected_options: inner.draw(selectedOptions, 'options') }),
      };
    }), { minSize: 1, maxSize: 2 }), 'cartItems');
    await state.compare('ADD', () => ({ cartItems }));
  },
  // The sandbox has 10-OFF and HEGEL25; codes match case-insensitively. Clearing coupons
  // with REPLACE is left out: on some carts the sandbox answers `Internal server error`.
  applyCoupons: async (tc, state) => {
    const type = tc.draw(gs.sampledFrom(['APPEND', 'REPLACE']), 'type');
    const couponCodes = tc.draw(gs.arrays(gs.sampledFrom(['10-OFF', '10-off', 'HEGEL25', 'NOT-A-COUPON']), {
      minSize: type === 'REPLACE' ? 1 : 0, maxSize: 2,
    }), 'couponCodes');
    await state.compare('APPLY', () => ({ couponCodes, type }));
  },
  update: async (tc, state) => {
    const updates = tc.draw(gs.arrays(gs.composite((inner) => ({
      sku: inner.draw(gs.oneOf(
        gs.sampledFrom([...SKUS, 'NOT-IN-CART']),
        gs.sampledFrom(CONFIGURABLE.variants.map(({ sku }) => sku)),
      ), 'line'),
      quantity: inner.draw(gs.integers({ minValue: 0, maxValue: 4 }), 'quantity'),
    })), { minSize: 1, maxSize: 2 }), 'updates');
    // A line missing from the cart gets a uid Commerce doesn't know.
    await state.compare('UPDATE', (side) => ({
      cartItems: updates.map(({ sku, quantity }) => ({
        cart_item_uid: side.uidOf(sku) ?? 'MTIzNDU2Nzg5', quantity,
      })),
    }));
  },
};

// Sends one mutation to both sides, then compares the responses and the stored carts.
async function newComparison() {
  const { model, sandbox } = sides();
  sandbox.cartId = await createGuestCart();
  return {
    compare: async (operation, variablesFor) => {
      const [field] = MUTATIONS[operation];
      const expected = outcome(field, await sandbox.send(operation, variablesFor(sandbox)));
      const actual = outcome(field, await model.send(operation, variablesFor(model)));
      assert.deepEqual(actual, expected, `${field} responds like Commerce`);
      assert.deepEqual(await model.stored(), await sandbox.stored(), `${field} stores what Commerce stores`);
      assert.deepEqual(await model.storedPrices(), await sandbox.storedPrices(), `${field} leaves Commerce's prices`);
    },
  };
}

test('sandbox: the in-memory cart backend behaves like Commerce', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    await hegel.stateful.runAsync(tc, { rules }, await newComparison(), { stepCount: 5 });
  }, settings);
});

// Random sequences rarely hold a coupon and an odd-priced line at once, so this fills a cart
// with lines whose discounts need rounding ($0.75 and $1.75), applies a coupon, maybe a
// second one (APPEND exceeds the one-coupon limit, REPLACE swaps), then changes quantities.
test('sandbox: coupon discounts match Commerce', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    const state = await newComparison();
    let room = 3;
    const cartItems = ['ADB156', 'ADB216', 'ADB150'].map((sku) => {
      const quantity = tc.draw(gs.integers({ minValue: 0, maxValue: room }), sku);
      room -= quantity;
      return { sku, quantity };
    }).filter(({ quantity }) => quantity > 0);
    tc.assume(cartItems.length > 0);
    await state.compare('ADD', () => ({ cartItems }));
    const codes = gs.sampledFrom(['10-OFF', '10-off', 'HEGEL25']);
    const types = gs.sampledFrom(['APPEND', 'REPLACE']);
    const couponCodes = [tc.draw(codes, 'code')];
    const type = tc.draw(types, 'type');
    await state.compare('APPLY', () => ({ couponCodes, type }));
    if (tc.draw(gs.booleans(), 'second coupon')) {
      const second = { couponCodes: [tc.draw(codes, 'second code')], type: tc.draw(types, 'second type') };
      await state.compare('APPLY', () => second);
    }
    const updates = cartItems.map(({ sku }) => ({
      sku, quantity: tc.draw(gs.integers({ minValue: 0, maxValue: 3 }), `new ${sku}`),
    }));
    await state.compare('UPDATE', (side) => ({
      cartItems: updates.map(({ sku, quantity }) => ({ cart_item_uid: side.uidOf(sku), quantity })),
    }));
  }, settings);
});
