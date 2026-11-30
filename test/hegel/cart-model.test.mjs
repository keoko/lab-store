// Checks the in-memory cart backend against the ACCS sandbox: the same random sequence of cart
// mutations goes to both, and their responses and stored carts must agree.
//   HEGEL_SANDBOX=1 node --test test/hegel/cart-model.test.mjs
// Each test case uses a fresh guest cart; no orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { SKUS, createCartBackend } from './cart-harness.mjs';
import {
  createGuestCart, gql, sandboxEnabled, storedCart,
} from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 15),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};

const CART = 'cart { itemsV2 { items { uid quantity product { sku } } } }';
const ADD = `mutation ($cartId: String!, $cartItems: [CartItemInput!]!) {
  addProductsToCart(cartId: $cartId, cartItems: $cartItems) { ${CART} user_errors { code message } }
}`;
const UPDATE = `mutation ($cartId: String!, $cartItems: [CartItemUpdateInput!]!) {
  updateCartItems(input: { cart_id: $cartId, cart_items: $cartItems }) { ${CART} errors { code message } }
}`;

// What both sides must agree on; uids differ, so lines are keyed by SKU.
const linesOf = (cart) => Object.fromEntries((cart?.itemsV2?.items ?? [])
  .map(({ product, quantity }) => [product.sku, quantity]));
const outcome = (field, { data, errors }) => ({
  error: errors?.map(({ message, extensions }) => ({ message, category: extensions?.category }))
    ?? null,
  userErrors: (data?.[field]?.user_errors ?? data?.[field]?.errors ?? [])
    .map(({ code, message }) => ({ code, message })),
  responseLines: data?.[field] ? linesOf(data[field].cart) : null,
});

function sides() {
  const backend = createCartBackend();
  const model = {
    send: async (operation, variables) => (await backend.fetch('https://commerce.test/graphql', {
      method: 'POST',
      body: JSON.stringify({ query: `mutation ${operation}`, variables: { ...variables, cartId: 'cart-1' } }),
    })).json(),
    uidOf: (sku) => backend.carts.get('cart-1').lines.find((line) => line.sku === sku)?.uid,
    stored: async () => Object.fromEntries(backend.carts.get('cart-1').lines
      .map(({ sku, quantity }) => [sku, quantity])),
  };
  const sandbox = {
    lines: [],
    send: async (operation, variables) => {
      const body = await gql(operation === 'ADD' ? ADD : UPDATE, { ...variables, cartId: sandbox.cartId });
      const field = operation === 'ADD' ? 'addProductsToCart' : 'updateCartItems';
      // Track uids from responses that Commerce saved.
      if (body.data?.[field] && !(operation === 'UPDATE' && body.data[field].errors?.length)) {
        sandbox.lines = body.data[field].cart.itemsV2.items;
      }
      return body;
    },
    uidOf: (sku) => sandbox.lines.find(({ product }) => product.sku === sku)?.uid,
    stored: async () => linesOf(await storedCart(sandbox.cartId)),
  };
  return { model, sandbox };
}

const rules = {
  add: async (tc, state) => {
    const cartItems = tc.draw(gs.arrays(gs.composite((inner) => ({
      sku: inner.draw(gs.sampledFrom([...SKUS, 'NOT-A-SKU']), 'sku'),
      quantity: inner.draw(gs.integers({ minValue: 1, maxValue: 3 }), 'quantity'),
    })), { minSize: 1, maxSize: 2 }), 'cartItems');
    await state.compare('addProductsToCart', 'ADD', () => ({ cartItems }));
  },
  update: async (tc, state) => {
    const updates = tc.draw(gs.arrays(gs.composite((inner) => ({
      sku: inner.draw(gs.sampledFrom([...SKUS, 'NOT-IN-CART']), 'line'),
      quantity: inner.draw(gs.integers({ minValue: 0, maxValue: 4 }), 'quantity'),
    })), { minSize: 1, maxSize: 2 }), 'updates');
    // A line missing from the cart gets a uid Commerce doesn't know.
    await state.compare('updateCartItems', 'UPDATE', (side) => ({
      cartItems: updates.map(({ sku, quantity }) => ({
        cart_item_uid: side.uidOf(sku) ?? 'MTIzNDU2Nzg5', quantity,
      })),
    }));
  },
};

test('sandbox: the in-memory cart backend behaves like Commerce', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    const { model, sandbox } = sides();
    sandbox.cartId = await createGuestCart();
    const state = {
      compare: async (field, operation, variablesFor) => {
        const expected = outcome(field, await sandbox.send(operation, variablesFor(sandbox)));
        const actual = outcome(field, await model.send(
          operation === 'ADD' ? 'ADD_PRODUCTS_TO_CART_MUTATION' : 'UPDATE_PRODUCTS_FROM_CART_MUTATION',
          variablesFor(model),
        ));
        assert.deepEqual(actual, expected, `${field} responds like Commerce`);
        assert.deepEqual(await model.stored(), await sandbox.stored(), `${field} stores what Commerce stores`);
      },
    };
    await hegel.stateful.runAsync(tc, { rules }, state, { stepCount: 5 });
  }, settings);
});
