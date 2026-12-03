// Checks the shipping methods of the in-memory cart backend against the ACCS sandbox: the same
// random sequence of cart changes, shipping and billing addresses and method selections goes to
// both, and whether the cart is virtual, the methods offered, the method selected, the billing
// address and the grand total must agree.
//   HEGEL_SANDBOX=1 node --test test/hegel/shipping-model.test.mjs
// Each test case uses a fresh guest cart; no orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  CONFIGURABLE, SHIPPING, SKUS, VIRTUAL, createCartBackend, lineQuantities, salableOptions,
} from './cart-harness.mjs';
import {
  COUNTRIES, acceptedAddressIn, acceptedAddressInput, addressInput, mutationAddress,
  savesWithError,
} from './checkout-harness.mjs';
import {
  createGuestCart, gql, lineSku, sandboxEnabled, storedCart,
} from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 15),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};

const PRICE = 'currency value';
const METHOD = `carrier_code carrier_title method_code method_title amount { ${PRICE} }
  price_excl_tax { ${PRICE} } price_incl_tax { ${PRICE} }`;
const TOTALS = 'prices { grand_total { value } }';
const BILLING = 'billing_address { firstname lastname street city postcode region { code } country { code } }';
const SHIPPING_ADDRESSES = `shipping_addresses {
    country { code }
    available_shipping_methods { ${METHOD} available error_message }
    selected_shipping_method { ${METHOD} }
  }`;
// Responses collect totals first, so Commerce reprices a restored method; stored carts are read
// with shipping first, as checkout reads them, so it doesn't.
const CART_FIELDS = `is_virtual ${TOTALS} ${BILLING} ${SHIPPING_ADDRESSES}`;
const STORED_FIELDS = `is_virtual ${BILLING} ${SHIPPING_ADDRESSES} ${TOTALS}`;
const CART = `cart { ${CART_FIELDS} }`;
const MUTATIONS = {
  ADD: ['addProductsToCart', 'ADD_PRODUCTS_TO_CART_MUTATION', `mutation ($cartId: String!, $cartItems: [CartItemInput!]!) {
    addProductsToCart(cartId: $cartId, cartItems: $cartItems) { ${CART} } }`],
  UPDATE: ['updateCartItems', 'UPDATE_PRODUCTS_FROM_CART_MUTATION', `mutation ($cartId: String!, $cartItems: [CartItemUpdateInput!]!) {
    updateCartItems(input: { cart_id: $cartId, cart_items: $cartItems }) { ${CART} } }`],
  APPLY: ['applyCouponsToCart', 'APPLY_COUPONS_TO_CART_MUTATION', `mutation ($cartId: String!, $couponCodes: [String!]!, $type: ApplyCouponsStrategy!) {
    applyCouponsToCart(input: { cart_id: $cartId, coupon_codes: $couponCodes, type: $type }) { ${CART} } }`],
  ADDRESS: ['setShippingAddressesOnCart', 'setShippingAddressOnCart', `mutation ($cartId: String!, $shippingAddress: ShippingAddressInput!) {
    setShippingAddressesOnCart(input: { cart_id: $cartId, shipping_addresses: [$shippingAddress] }) { ${CART} } }`],
  BILLING: ['setBillingAddressOnCart', 'setBillingAddress', `mutation ($cartId: String!, $billingAddress: BillingAddressInput!) {
    setBillingAddressOnCart(input: { cart_id: $cartId, billing_address: $billingAddress }) { ${CART} } }`],
  // Checkout's save with "bill to shipping address" on: both fields in one request.
  SHIP_AND_BILL: ['setBillingAddressOnCart', 'setShippingAddressOnCartAndUseAsBilling', `mutation ($cartId: String!, $shippingAddress: ShippingAddressInput!) {
    setShippingAddressesOnCart(input: { cart_id: $cartId, shipping_addresses: [$shippingAddress] }) { ${CART} }
    setBillingAddressOnCart(input: { cart_id: $cartId, billing_address: { same_as_shipping: true } }) { ${CART} } }`],
  METHODS: ['setShippingMethodsOnCart', 'setShippingMethodsOnCart', `mutation ($cartId: String!, $shippingMethods: [ShippingMethodInput!]!) {
    setShippingMethodsOnCart(input: { cart_id: $cartId, shipping_methods: $shippingMethods }) { ${CART} } }`],
};

const billingOf = ({
  firstname, lastname, street, city, postcode, region, country,
}) => ({
  firstname, lastname, street, city, postcode, region: region?.code ?? null, country: country.code,
});
// Shipping as shoppers see it: where to, which methods at what price, which one is chosen.
const shippingOf = (cart) => cart && {
  virtual: cart.is_virtual,
  grandTotal: cart.prices.grand_total.value,
  billing: cart.billing_address && billingOf(cart.billing_address),
  addresses: cart.shipping_addresses.map((address) => ({
    country: address.country.code,
    available: address.available_shipping_methods,
    selected: address.selected_shipping_method,
  })),
};
const outcome = (field, { data, errors }) => ({
  error: errors?.map(({ message, extensions }) => ({ message, category: extensions?.category }))
    ?? null,
  response: shippingOf(data?.[field]?.cart),
});

function sides() {
  const backend = createCartBackend();
  const model = {
    send: async (operation, variables) => (await backend.fetch('https://commerce.test/graphql', {
      method: 'POST',
      body: JSON.stringify({
        // The sandbox's query, named for the model's resolver; its field order matters.
        query: MUTATIONS[operation][2].replace(/^mutation/, `mutation ${MUTATIONS[operation][1]}`),
        variables: { ...variables, cartId: 'cart-1' },
      }),
    })).json(),
    uids: async () => Object.fromEntries(backend.carts.get('cart-1').lines
      .map(({ sku, uid }) => [sku, uid])),
    stored: async () => shippingOf(backend.cartJson()),
  };
  const sandbox = {
    send: (operation, variables) => gql(MUTATIONS[operation][2], {
      ...variables, cartId: sandbox.cartId,
    }),
    uids: async () => Object.fromEntries((await storedCart(sandbox.cartId)).itemsV2.items
      .map((item) => [lineSku(item), item.uid])),
    stored: async () => shippingOf((await gql(
      `query ($cartId: String!) { cart(cart_id: $cartId) { ${STORED_FIELDS} } }`,
      { cartId: sandbox.cartId },
    )).data.cart),
  };
  return { model, sandbox };
}

const carriers = [...Object.keys(SHIPPING), 'ups'];
const rules = {
  add: async (tc, state) => {
    const cartItems = tc.draw(gs.arrays(gs.composite((inner) => {
      const sku = inner.draw(gs.oneOf(gs.sampledFrom(SKUS), gs.just(CONFIGURABLE.sku)), 'sku');
      return {
        sku,
        quantity: inner.draw(lineQuantities(), 'quantity'),
        ...(sku === CONFIGURABLE.sku && { selected_options: inner.draw(salableOptions, 'options') }),
      };
    }), { minSize: 1, maxSize: 2 }), 'cartItems');
    await state.compare('ADD', () => ({ cartItems }));
  },
  // Lines are changed or removed; emptying the cart keeps the selected method.
  update: async (tc, state) => {
    const quantity = tc.draw(lineQuantities(0), 'quantity');
    const line = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }), 'line');
    await state.compare('UPDATE', async (side) => {
      const uids = await side.uids();
      const skus = Object.keys(uids).sort();
      return skus.length === 0 ? null : {
        cartItems: [{ cart_item_uid: uids[skus[line % skus.length]], quantity }],
      };
    });
  },
  // A coupon can take the subtotal after discount below the free shipping minimum. Clearing
  // coupons is left out, as in cart-model.test.mjs.
  applyCoupon: async (tc, state) => {
    const couponCodes = [tc.draw(gs.sampledFrom(['10-OFF', 'HEGEL25']), 'coupon')];
    const type = tc.draw(gs.sampledFrom(['APPEND', 'REPLACE']), 'type');
    await state.compare('APPLY', () => ({ couponCodes, type }));
  },
  setAddress: async (tc, state) => {
    const address = mutationAddress(tc.draw(acceptedAddressInput, 'address'));
    const operation = tc.draw(gs.sampledFrom(['ADDRESS', 'SHIP_AND_BILL']), 'with billing');
    await state.compare(operation, () => ({ shippingAddress: { address } }));
  },
  // A billing address of its own, which Commerce may reject, or a copy of the shipping address.
  // Addresses Commerce saves and then fails on are known gaps (see checkout-addresses.test.mjs).
  setBilling: async (tc, state) => {
    const billingAddress = tc.draw(gs.booleans(), 'same as shipping')
      ? { same_as_shipping: true }
      : {
        address: mutationAddress(tc.draw(gs.oneOf(acceptedAddressInput, addressInput)
          .filter((input) => !savesWithError(input)), 'billing')),
      };
    await state.compare('BILLING', () => ({ billingAddress }));
  },
  // Usually one method, as the drop-in sends; Commerce rejects none or several.
  setMethods: async (tc, state) => {
    const count = tc.draw(gs.sampledFrom([1, 1, 1, 1, 0, 2]), 'count');
    const shippingMethods = Array.from({ length: count }, (_, index) => {
      const carrier = tc.draw(gs.sampledFrom(carriers), `carrier ${index}`);
      return {
        carrier_code: carrier,
        method_code: tc.draw(gs.sampledFrom([carrier, carrier, carrier, ...carriers]), `method ${index}`),
      };
    });
    await state.compare('METHODS', () => ({ shippingMethods }));
  },
};

// Sends one mutation to both sides, then compares the responses and the stored carts.
async function newComparison() {
  const { model, sandbox } = sides();
  sandbox.cartId = await createGuestCart();
  return {
    compare: async (operation, variablesFor) => {
      const [field] = MUTATIONS[operation];
      const sandboxVariables = await variablesFor(sandbox);
      const modelVariables = await variablesFor(model);
      if (!sandboxVariables || !modelVariables) return;
      const expected = outcome(field, await sandbox.send(operation, sandboxVariables));
      const actual = outcome(field, await model.send(operation, modelVariables));
      assert.deepEqual(actual, expected, `${field} responds like Commerce`);
      assert.deepEqual(await model.stored(), await sandbox.stored(), `${field} leaves Commerce's shipping`);
    },
  };
}

// Methods are only offered to a cart with items and a shipping address, so each case starts
// with both and a method choice, then runs random steps.
test('sandbox: the in-memory shipping methods behave like Commerce', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    const state = await newComparison();
    await rules.add(tc, state);
    await rules.setAddress(tc, state);
    await rules.setMethods(tc, state);
    await hegel.stateful.runAsync(tc, { rules }, state, { stepCount: 6 });
  }, settings);
});

// Random sequences rarely select free shipping, which needs a free shipping country and a
// subtotal after discount at the minimum. This fills a cart, ships it to one of those
// countries or any other, selects free shipping, then makes one change that may take it away
// (emptying the cart among them), and adds an item back.
test('sandbox: free shipping is dropped like Commerce drops it', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    const state = await newComparison();
    const cartItems = ['ADB174', 'ADB150', 'ADB156', 'ADB216'].map((sku) => {
      const quantity = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }), sku);
      return { sku, quantity };
    }).filter(({ quantity }) => quantity > 0);
    tc.assume(cartItems.length > 0);
    await state.compare('ADD', () => ({ cartItems }));
    const address = mutationAddress(tc.draw(acceptedAddressIn(gs.oneOf(
      gs.sampledFrom(SHIPPING.freeshipping.countries),
      gs.sampledFrom(COUNTRIES.countries.map(({ code }) => code)),
    )), 'address'));
    await state.compare('ADDRESS', () => ({ shippingAddress: { address } }));
    await state.compare('METHODS', () => ({ shippingMethods: [{ carrier_code: 'freeshipping', method_code: 'freeshipping' }] }));
    const change = tc.draw(gs.sampledFrom(['coupon', 'update', 'empty', 'address', 'flatrate']), 'change');
    if (change === 'coupon') await rules.applyCoupon(tc, state);
    if (change === 'update' || change === 'empty') {
      const quantities = cartItems.map(({ sku }) => [
        sku, change === 'empty' ? 0 : tc.draw(gs.integers({ minValue: 0, maxValue: 3 }), `new ${sku}`),
      ]);
      await state.compare('UPDATE', async (side) => {
        const uids = await side.uids();
        return {
          cartItems: quantities.map(([sku, quantity]) => ({ cart_item_uid: uids[sku], quantity })),
        };
      });
    }
    if (change === 'address') await rules.setAddress(tc, state);
    if (change === 'flatrate') await state.compare('METHODS', () => ({ shippingMethods: [{ carrier_code: 'flatrate', method_code: 'flatrate' }] }));
    const sku = tc.draw(gs.sampledFrom(SKUS), 'add back');
    await state.compare('ADD', () => ({ cartItems: [{ sku, quantity: 1 }] }));
  }, settings);
});

// Random sequences rarely remove every item that ships while keeping a virtual one. This fills a
// cart with both kinds, ships it and picks a method, removes the items that ship, makes random
// changes and adds an item back.
test('sandbox: a virtual cart hides and restores shipping like Commerce', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    const state = await newComparison();
    const [virtualSku] = VIRTUAL;
    const physical = SKUS.filter((sku) => !VIRTUAL.has(sku));
    const cartItems = [virtualSku, ...physical].map((sku) => ({
      sku, quantity: tc.draw(lineQuantities(0), sku),
    })).filter(({ quantity }) => quantity > 0);
    tc.assume(cartItems.some(({ sku }) => sku === virtualSku)
      && cartItems.some(({ sku }) => sku !== virtualSku));
    await state.compare('ADD', () => ({ cartItems }));
    await rules.setAddress(tc, state);
    await rules.setMethods(tc, state);
    await state.compare('UPDATE', async (side) => {
      const uids = await side.uids();
      return {
        cartItems: physical.filter((sku) => uids[sku])
          .map((sku) => ({ cart_item_uid: uids[sku], quantity: 0 })),
      };
    });
    await hegel.stateful.runAsync(tc, { rules }, state, { stepCount: 3 });
    const sku = tc.draw(gs.sampledFrom(physical), 'add back');
    const quantity = tc.draw(lineQuantities(), 'quantity');
    await state.compare('ADD', () => ({ cartItems: [{ sku, quantity }] }));
  }, settings);
});
