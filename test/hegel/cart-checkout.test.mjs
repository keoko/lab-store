// Runs the cart and checkout drop-ins together, as on the checkout page, against the cart model
// and, with HEGEL_SANDBOX=1, against the ACCS sandbox:
//   HEGEL_SANDBOX=1 node --test test/hegel/cart-checkout.test.mjs
// Each sandbox test case uses a fresh guest cart; no orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  CONFIGURABLE, COUPONS, SHIPPING, SKUS, cartFromModel, createCartBackend, pricesFromModel,
  salableOptions, shippingFailsOverLimit,
} from './cart-harness.mjs';
import { acceptedAddressIn, acceptedAddressInput, savesWithError } from './checkout-harness.mjs';
import { deliverEvents } from './dropin-realm.mjs';
import { detects, knownGap } from './known-gap.mjs';
import { loadCartAndCheckout, settle, tick } from './page-harness.mjs';
import {
  cartFromSandbox, createGuestCart, sandboxEnabled, sandboxFetch, storedCart,
} from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 100),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};
const sandboxSettings = { ...settings, testCases: Number(process.env.HEGEL_TEST_CASES || 10) };
// Known-gap and seeded-fault tests only need a failure, not a minimal one.
const { Phase } = hegel;
const unshrunk = { ...settings, phases: [Phase.Explicit, Phase.Reuse, Phase.Generate] };

const MAX_QUANTITY = 3;
const ADDRESSES = {
  Austin: {
    firstName: 'Ada', lastName: 'Lovelace', street: ['1 Main St'], city: 'Austin', region: 'TX', postcode: '78701', countryCode: 'US', telephone: '5550100',
  },
};

// Half the addresses are in a country with free shipping, so both rate tables are reached.
// Addresses Commerce saves and then fails on are known gaps with their own tests.
const shippingAddress = gs.oneOf(
  acceptedAddressIn(gs.sampledFrom(SHIPPING.freeshipping.countries)),
  acceptedAddressInput,
).filter((input) => !savesWithError(input));

// Shipping as checkout shows it and as Commerce stores it: country, the offered methods, and
// the selected method, each with its titles, amount and prices with and without tax.
const methodFromCheckout = (method) => [`${method.carrier.code} - ${method.code}`, {
  carrierTitle: method.carrier.title,
  title: method.title,
  amount: method.amount.value,
  exclTax: method.amountExclTax?.value ?? null,
  inclTax: method.amountInclTax?.value ?? null,
}];
const methodFromCommerce = (method) => [`${method.carrier_code} - ${method.method_code}`, {
  carrierTitle: method.carrier_title,
  title: method.method_title,
  amount: method.amount.value,
  exclTax: method.price_excl_tax?.value ?? null,
  inclTax: method.price_incl_tax?.value ?? null,
}];
const shippingFromCheckout = (cart) => {
  const address = cart?.shippingAddresses?.[0];
  if (!address) return null;
  const selected = address.selectedShippingMethod;
  return {
    country: address.country.code,
    city: address.city,
    rates: Object.fromEntries((address.availableShippingMethods ?? []).map(methodFromCheckout)),
    selected: selected ? Object.fromEntries([methodFromCheckout(selected)]) : null,
  };
};
const shippingFromCommerce = (cart) => {
  const address = cart.shipping_addresses[0];
  if (!address) return null;
  const selected = address.selected_shipping_method;
  return {
    country: address.country.code,
    city: address.city,
    rates: Object.fromEntries(address.available_shipping_methods.map(methodFromCommerce)),
    selected: selected ? Object.fromEntries([methodFromCommerce(selected)]) : null,
  };
};

async function settledCheck({ commerceCart, page }) {
  const stored = await commerceCart();
  assert.deepEqual(cartFromModel(page.publishedCart()), cartFromSandbox(stored), 'the cart matches Commerce');
  assert.equal(page.checkoutCart()?.isEmpty ?? true, stored.total_quantity === 0, 'checkout knows whether the cart is empty');
  assert.deepEqual(shippingFromCheckout(page.checkoutCart()), shippingFromCommerce(stored), 'checkout shows the Commerce shipping address, rates and method');
  assert.equal(pricesFromModel(page.publishedCart()).grandTotal, stored.prices.grand_total.value, 'the cart total includes the Commerce shipping rate');
}

// Runs one shopper action until the page is quiet. The action must reject exactly when
// Commerce reports an error for one of its requests.
async function run(state, label, call) {
  const first = state.transport.requests.length;
  const pending = call().then(() => 'fulfilled', () => 'rejected');
  pending.then(() => { pending.done = true; });
  state.pending.push(pending);
  await settle(state);
  const status = await pending;
  const failed = state.transport.requests.slice(first).some(({ errors }) => errors.length > 0);
  assert.equal(status === 'rejected', failed, `${label} reports ${status}, Commerce ${failed ? 'failed' : 'succeeded'}`);
}

const COUPON_CODES = [...Object.keys(COUPONS), '10-off', 'NOT-A-COUPON'];

// `clearCoupons` draws REPLACE with no codes, which the cart sends when the last coupon is
// removed. The sandbox sometimes fails it with `Internal server error` (see the README), so
// sandbox runs leave it out.
function machine({ anyMethod = false, clearCoupons = true } = {}) {
  const lines = (state) => state.page.publishedCart()?.items ?? [];
  const rules = {
    // One add may take the cart past the limit (each new line is checked on its own); a line
    // over it rejects the whole add.
    add: (tc, state) => {
      const items = tc.draw(gs.arrays(gs.composite((inner) => {
        const sku = inner.draw(gs.sampledFrom([...SKUS, CONFIGURABLE.sku]), 'sku');
        return {
          sku,
          quantity: inner.draw(gs.integers({ minValue: 1, maxValue: MAX_QUANTITY }), 'quantity'),
          ...(sku === CONFIGURABLE.sku && { optionsUIDs: inner.draw(salableOptions, 'options') }),
        };
      }), { minSize: 1, maxSize: 2 }), 'items');
      return run(state, `addProductsToCart(${JSON.stringify(items)})`, () => state.page.addProductsToCart(items));
    },
    // An update over the cart's 3-unit limit publishes the unsaved quantity (a known gap, see
    // cart.test.mjs), so only removals and quantities within the limit are drawn.
    updateLine: (tc, state) => {
      if (lines(state).length === 0) return undefined;
      const line = tc.draw(gs.sampledFrom(lines(state)), 'line');
      const others = cartFromModel(state.page.publishedCart()).totalQuantity - line.quantity;
      const quantity = tc.draw(gs.integers({
        minValue: 0, maxValue: Math.max(0, MAX_QUANTITY - others),
      }), 'quantity');
      return run(state, `updateProductsFromCart(${line.sku}→${quantity})`, () => state.page.updateProductsFromCart([{ uid: line.uid, quantity }]));
    },
    // Coupons move the subtotal across the free-shipping minimum, both ways.
    applyCoupons: (tc, state) => {
      const type = tc.draw(gs.sampledFrom(['APPEND', 'REPLACE']), 'type');
      const codes = tc.draw(gs.arrays(gs.sampledFrom(COUPON_CODES), {
        minSize: type === 'REPLACE' && !clearCoupons ? 1 : 0, maxSize: 2,
      }), 'codes');
      return run(state, `applyCouponsToCart(${JSON.stringify(codes)}, ${type})`, () => state.page.applyCouponsToCart(codes, type));
    },
    // Without bill to shipping, checkout saves the shipping address alone.
    toggleBillToShipping: (tc, state) => {
      state.page.setBillToShipping(tc.draw(gs.booleans(), 'billToShipping'));
    },
    // An address saved with a max-items error is a known gap with its own test below.
    setShippingAddress: (tc, state) => {
      if (shippingFailsOverLimit(lines(state))) return undefined;
      const address = tc.draw(shippingAddress, 'address');
      return run(state, `setShippingAddress(${address.countryCode})`, () => state.page.setShippingAddress(address));
    },
    // The shopper picks one of the methods checkout shows. With `anyMethod`, any configured
    // method may be sent, as from a stale page; Commerce rejects one it doesn't offer.
    setShippingMethod: (tc, state) => {
      const shown = (state.page.checkoutCart()?.shippingAddresses?.[0]?.availableShippingMethods
        ?? []).map(({ carrier }) => carrier.code);
      const methods = anyMethod ? Object.keys(SHIPPING) : shown;
      if (!methods.length) return undefined;
      const carrier = tc.draw(gs.sampledFrom(methods), 'method');
      return run(state, `setShippingMethods(${carrier})`, () => state.page.setShippingMethods([
        { carrierCode: carrier, methodCode: carrier },
      ]));
    },
    settle: async (_tc, state) => {
      await settle(state);
      await settledCheck(state);
    },
  };
  return { rules };
}

const modelPage = () => {
  const transport = Object.assign(createCartBackend(), { cartId: 'cart-1', tickMs: 0 });
  return { transport, commerceCart: async () => transport.cartJson() };
};
const sandboxPage = async () => {
  const transport = sandboxFetch();
  transport.cartId = await createGuestCart();
  return { transport, commerceCart: () => storedCart(transport.cartId) };
};

// Random reordering rarely produces the one order that exposes the stale-refresh gap below,
// and a later cart refresh hides cart-side reordering on this page, so this property runs
// requests in order; the gap has its own deterministic test.
async function runPageProperty(newPage, testSettings, {
  mutate, anyMethod, clearCoupons,
} = {}) {
  await hegel.testAsync(async (tc) => {
    const state = { ...await newPage(), pending: [] };
    state.page = await loadCartAndCheckout(state.transport, { mutate });
    await settle(state);
    // Methods are only offered to a cart with items and a shipping address, so each case
    // starts with both.
    const page = machine({ anyMethod, clearCoupons });
    page.rules.toggleBillToShipping(tc, state);
    await page.rules.add(tc, state);
    await page.rules.setShippingAddress(tc, state);
    await hegel.stateful.runAsync(tc, page, state, { stepCount: 8 });
    await settle(state);
    await settledCheck(state);
  }, testSettings);
}

// Random sequences rarely see Commerce drop a selected method. This fills a cart, ships it
// to a free shipping country or any other, selects free shipping, then makes one change that
// may take it away (emptying the cart among them), and adds an item back.
async function runFreeShippingDrop(newPage, testSettings) {
  await hegel.testAsync(async (tc) => {
    const state = { ...await newPage(), pending: [] };
    state.page = await loadCartAndCheckout(state.transport);
    await settle(state);
    const { rules } = machine();
    let room = MAX_QUANTITY;
    const cartItems = SKUS.map((sku) => {
      const quantity = tc.draw(gs.integers({ minValue: 0, maxValue: room }), sku);
      room -= quantity;
      return { sku, quantity };
    }).filter(({ quantity }) => quantity > 0);
    tc.assume(cartItems.length > 0);
    await run(state, 'fill the cart', () => state.page.addProductsToCart(cartItems));
    await rules.setShippingAddress(tc, state);
    const select = (carrier) => run(state, `setShippingMethods(${carrier})`, () => state.page.setShippingMethods([
      { carrierCode: carrier, methodCode: carrier },
    ]));
    await select('freeshipping');
    const change = tc.draw(gs.sampledFrom(['coupon', 'update', 'empty', 'address', 'flatrate']), 'change');
    if (change === 'coupon') await rules.applyCoupons(tc, state);
    if (change === 'update') await rules.updateLine(tc, state);
    if (change === 'empty') {
      const lines = state.page.publishedCart().items.map(({ uid }) => ({ uid, quantity: 0 }));
      await run(state, 'empty the cart', () => state.page.updateProductsFromCart(lines));
    }
    if (change === 'address') await rules.setShippingAddress(tc, state);
    if (change === 'flatrate') await select('flatrate');
    await settledCheck(state);
    await rules.add(tc, state);
    await settledCheck(state);
  }, testSettings);
}

const property = 'cart and checkout match Commerce after cart, coupon, address and shipping method changes';
test(property, async () => {
  await runPageProperty(modelPage, settings);
});

test(`sandbox: ${property}`, { skip }, async () => {
  await runPageProperty(sandboxPage, sandboxSettings, { clearCoupons: false });
});

const drop = 'checkout shows free shipping dropped as Commerce drops it';
test(drop, async () => {
  await runFreeShippingDrop(modelPage, settings);
});

test(`sandbox: ${drop}`, { skip }, async () => {
  await runFreeShippingDrop(sandboxPage, sandboxSettings);
});

// Commerce rejects a method it doesn't offer and clears the method selected before, but
// checkout publishes nothing, so it keeps showing the old method and the cart its rate.
const STALE_METHOD = /^checkout shows the Commerce shipping address, rates and method$/;
const rejectedMethod = 'checkout drops the selected method when Commerce clears it on a rejected selection';
test(`known gap (rejected method): ${rejectedMethod}`, async () => {
  // The gap needs a selected method and then an unoffered one, so it takes more cases to reach.
  await knownGap(
    () => runPageProperty(modelPage, { ...unshrunk, testCases: 500 }, { anyMethod: true }),
    STALE_METHOD,
  );
});

test(`sandbox: ${rejectedMethod}`, { skip, todo: 'known drop-in gap: a rejected method selection is not reconciled' }, async () => {
  await runPageProperty(sandboxPage, { ...sandboxSettings, phases: unshrunk.phases }, {
    anyMethod: true, clearCoupons: false,
  });
});

test('the page property detects checkout keeping its rates after a cart change', async () => {
  const ignoreCartUpdates = (url, text) => (url.pathname.endsWith('/storefront-checkout/api.js')
    ? text.replace('["cart/updated",Te]', '["cart/updated",()=>{}]')
    : text);
  await detects(
    () => runPageProperty(modelPage, unshrunk, { mutate: ignoreCartUpdates }),
    STALE_METHOD,
  );
});

// Commerce checks the cart limit after saving a shipping address. On a cart over the limit
// with an ADB150 or ADB156 line at 3 units, it rejects the address but keeps it, and checkout
// publishes nothing. One add of 3 × ADB150 and 3 × ADB174 is accepted, since each new line is
// checked on its own.
async function runOverLimitAddress(newPage) {
  const state = { ...await newPage(), pending: [] };
  state.page = await loadCartAndCheckout(state.transport);
  await settle(state);
  await run(state, 'fill the cart past the limit', () => state.page.addProductsToCart([
    { sku: 'ADB150', quantity: 3 }, { sku: 'ADB174', quantity: 3 },
  ]));
  await run(state, 'setShippingAddress(Austin)', () => state.page.setShippingAddress(ADDRESSES.Austin));
  assert.equal(shippingFromCommerce(await state.commerceCart())?.city, 'Austin', 'Commerce saves the address');
  await settledCheck(state);
}
const overLimitAddress = 'checkout shows an address Commerce saved with a max-items error';
test(`known gap (address saved over the limit): ${overLimitAddress}`, () => knownGap(
  () => runOverLimitAddress(modelPage),
  STALE_METHOD,
));

test(`sandbox: ${overLimitAddress}`, { skip, todo: 'known drop-in gap: an address saved with an error is not published' }, async () => {
  await runOverLimitAddress(sandboxPage);
});

test('sandbox: a stale checkout refresh does not hide a newer shipping address', { skip, todo: 'known drop-in gap: checkout refreshes are not ordered with updates' }, async () => {
  const transport = sandboxFetch({ holdResponses: true, hold: () => true });
  transport.cartId = await createGuestCart();
  const state = { transport, pending: [], commerceCart: () => storedCart(transport.cartId) };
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
  assert.equal(shippingFromCommerce(await storedCart(transport.cartId))?.city, 'Austin', 'Commerce saves the address');
  await settledCheck(state);
});
