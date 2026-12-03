// Runs the cart and checkout drop-ins together, as on the checkout page, against the cart model
// and, with HEGEL_SANDBOX=1, against the ACCS sandbox:
//   HEGEL_SANDBOX=1 node --test test/hegel/cart-checkout.test.mjs
// Each sandbox test case uses a fresh guest cart, or a fresh customer with a random address
// book, deleted after the run; no orders are placed.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  CONFIGURABLE, COUPONS, SHIPPING, SKUS, VIRTUAL, cartFromModel, createCartBackend, pricesFromModel,
  salableOptions,
} from './cart-harness.mjs';
import {
  acceptedAddressIn, acceptedAddressInput, addressInput, savesWithError,
} from './checkout-harness.mjs';
import { deliverEvents } from './dropin-realm.mjs';
import { emailInput } from './email.mjs';
import { detects, knownGap } from './known-gap.mjs';
import { loadCartAndCheckout, settle, tick } from './page-harness.mjs';
import {
  cartFromSandbox, createGuestCart, sandboxEnabled, sandboxFetch, storedCart,
} from './sandbox.mjs';
import {
  addressBook, addressIdFor, modelAddressBook, otherAddressId, removeCustomers, sandboxCustomer,
} from './address-book.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 100),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};
const sandboxSettings = { ...settings, testCases: Number(process.env.HEGEL_TEST_CASES || 10) };
// Known-gap and seeded-fault tests only need a failure, not a minimal one.
const { Phase } = hegel;
const unshrunk = { ...settings, phases: [Phase.Explicit, Phase.Reuse, Phase.Generate] };

// Quantities stay below stock and the line maximum; adds past it are partial adds (a known
// gap, see cart.test.mjs).
const MAX_DRAWN = 3;
const ADDRESSES = {
  Austin: {
    firstName: 'Ada', lastName: 'Lovelace', street: ['1 Main St'], city: 'Austin', region: 'TX', postcode: '78701', countryCode: 'US', telephone: '5550100',
  },
};

// Half the addresses are in a country with free shipping, so both rate tables are reached.
// Addresses Commerce saves and then fails on are known gaps with their own tests.
const freeShippingAddress = acceptedAddressIn(gs.sampledFrom(SHIPPING.freeshipping.countries))
  .filter((input) => !savesWithError(input));
const shippingAddress = gs.oneOf(freeShippingAddress, acceptedAddressInput)
  .filter((input) => !savesWithError(input));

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
// An address as checkout shows it and as Commerce stores it, with the address book entry it
// was copied from. Checkout drops empty street lines, an empty postcode, and a region without
// a code.
const addressFromCheckout = (address) => ({
  id: address.id ?? null,
  firstName: address.firstName,
  lastName: address.lastName,
  street: address.street,
  city: address.city,
  postcode: address.postCode ?? null,
  region: address.region?.code || null,
  country: address.country.code,
});
const addressFromCommerce = (address) => ({
  id: address.id ?? null,
  firstName: address.firstname,
  lastName: address.lastname,
  street: address.street.filter(Boolean),
  city: address.city,
  postcode: address.postcode || null,
  region: address.region?.code || null,
  country: address.country.code,
});
const shippingFromCheckout = (cart) => {
  const address = cart?.shippingAddresses?.[0];
  if (!address) return null;
  const selected = address.selectedShippingMethod;
  return {
    ...addressFromCheckout(address),
    rates: Object.fromEntries((address.availableShippingMethods ?? []).map(methodFromCheckout)),
    selected: selected ? Object.fromEntries([methodFromCheckout(selected)]) : null,
  };
};
const shippingFromCommerce = (cart) => {
  const address = cart.shipping_addresses[0];
  if (!address) return null;
  const selected = address.selected_shipping_method;
  return {
    ...addressFromCommerce(address),
    rates: Object.fromEntries(address.available_shipping_methods.map(methodFromCommerce)),
    selected: selected ? Object.fromEntries([methodFromCommerce(selected)]) : null,
  };
};

const billingFromCheckout = (cart) => (cart?.billingAddress
  ? addressFromCheckout(cart.billingAddress) : null);
const billingFromCommerce = (cart) => (cart.billing_address
  ? addressFromCommerce(cart.billing_address) : null);

async function settledCheck({ commerceCart, page, signedIn }) {
  const stored = await commerceCart();
  const checkout = page.checkoutCart();
  assert.equal(checkout?.isGuest ?? !signedIn, !signedIn, 'checkout knows whether the shopper is signed in');
  assert.equal(checkout?.email ?? null, stored.email, 'checkout shows the Commerce cart email');
  assert.deepEqual(cartFromModel(page.publishedCart()), cartFromSandbox(stored), 'the cart matches Commerce');
  assert.equal(checkout?.isEmpty ?? true, stored.total_quantity === 0, 'checkout knows whether the cart is empty');
  assert.equal(checkout?.isVirtual ?? false, stored.is_virtual, 'checkout knows whether the cart is virtual');
  assert.deepEqual(billingFromCheckout(checkout), billingFromCommerce(stored), 'checkout shows the Commerce billing address');
  assert.deepEqual(shippingFromCheckout(checkout), shippingFromCommerce(stored), 'checkout shows the Commerce shipping address, rates and method');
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

// An address book entry the shopper picks, usually their own; another customer's or a missing
// one, which Commerce rejects, stands for a stale page. Guests may send them too.
const savedAddress = (tc, state, ids = addressIdFor(state.customer)) => ({
  customerAddressId: tc.draw(ids, 'customer_address_id'),
});
const describe = (input) => input.address?.countryCode
  ?? (input.customerAddressId ? `saved #${input.customerAddressId}` : 'same as shipping');

const COUPON_CODES = [...Object.keys(COUPONS), '10-off', 'NOT-A-COUPON'];

// `clearCoupons` draws REPLACE with no codes, which the cart sends when the last coupon is
// removed. The sandbox sometimes fails it with `Internal server error` (see the README), so
// sandbox runs leave it out.
function machine({ anyMethod = false, clearCoupons = true } = {}) {
  const lines = (state) => state.page.publishedCart()?.items ?? [];
  const rules = {
    add: (tc, state) => {
      const items = tc.draw(gs.arrays(gs.composite((inner) => {
        const sku = inner.draw(gs.sampledFrom([...SKUS, CONFIGURABLE.sku]), 'sku');
        return {
          sku,
          quantity: inner.draw(gs.integers({ minValue: 1, maxValue: MAX_DRAWN }), 'quantity'),
          ...(sku === CONFIGURABLE.sku && { optionsUIDs: inner.draw(salableOptions, 'options') }),
        };
      }), { minSize: 1, maxSize: 2 }), 'items');
      return run(state, `addProductsToCart(${JSON.stringify(items)})`, () => state.page.addProductsToCart(items));
    },
    updateLine: (tc, state) => {
      if (lines(state).length === 0) return undefined;
      const line = tc.draw(gs.sampledFrom(lines(state)), 'line');
      const quantity = tc.draw(gs.integers({ minValue: 0, maxValue: MAX_DRAWN }), 'quantity');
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
      state.billToShipping = tc.draw(gs.booleans(), 'billToShipping');
      state.page.setBillToShipping(state.billToShipping);
    },
    // A third of the addresses are picked from the address book (see `savedAddress`).
    // A shipping save Commerce rejects with bill to shipping on, on a virtual cart or for a
    // saved address that isn't the shopper's, is a known gap with its own test below.
    // Checkout bills to shipping until the shopper turns it off.
    setShippingAddress: (tc, state) => {
      const billToShipping = state.billToShipping ?? true;
      tc.assume(!(state.page.checkoutCart()?.isVirtual && billToShipping));
      const ownIds = state.signedIn ? state.customer.book.map(({ id }) => id) : [];
      const saved = tc.draw(gs.integers({ minValue: 0, maxValue: 2 }), 'saved') === 0
        && (!billToShipping || ownIds.length > 0);
      const input = saved
        ? savedAddress(tc, state, billToShipping ? gs.sampledFrom(ownIds) : undefined)
        : { address: tc.draw(shippingAddress, 'address') };
      return run(state, `setShippingAddress(${describe(input)})`, () => state.page.setShippingAddress(input));
    },
    // A virtual cart has no shipping address, so checkout asks for billing alone. The address
    // may be one Commerce rejects.
    setBillingAddress: (tc, state) => {
      const input = {
        'same as shipping': () => ({ sameAsShipping: true }),
        typed: () => ({ address: tc.draw(gs.oneOf(acceptedAddressInput, addressInput).filter((address) => !savesWithError(address)), 'billing') }),
        saved: () => savedAddress(tc, state),
      }[tc.draw(gs.sampledFrom(['same as shipping', 'typed', 'saved']), 'billing source')]();
      return run(state, `setBillingAddress(${describe(input)})`, () => state.page.setBillingAddress(input));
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
    // The checkout login form saves a guest's email; Commerce refuses invalid ones (see
    // email.mjs) and any from a signed-in shopper.
    setGuestEmail: (tc, state) => {
      const email = tc.draw(emailInput, 'email');
      return run(state, `setGuestEmailOnCart(${JSON.stringify(email)})`, () => state.page.setGuestEmailOnCart(email));
    },
    settle: async (_tc, state) => {
      await settle(state);
      await settledCheck(state);
    },
  };
  return { rules };
}

// `entries` is the signed-in customer's address book, or null for a guest.
const modelPage = ({ entries }) => {
  const customer = modelAddressBook(entries ?? []);
  const transport = Object.assign(createCartBackend({
    signedIn: Boolean(entries),
    addressBook: customer.book,
    otherAddressIds: [customer.otherAddressId],
  }), { cartId: entries ? 'customer-cart' : 'cart-1', tickMs: 0 });
  return { transport, customer, commerceCart: async () => transport.cartJson() };
};
// Signed-in pages use a throwaway customer each, deleted when the file's tests end.
after(removeCustomers);
const sandboxPage = async ({ entries }) => {
  const transport = sandboxFetch();
  if (!entries) {
    transport.cartId = await createGuestCart();
    return {
      transport,
      customer: { otherAddressId: await otherAddressId() },
      commerceCart: () => storedCart(transport.cartId),
    };
  }
  const customer = await sandboxCustomer(entries);
  transport.token = customer.token;
  transport.cartId = (await customer.cart()).id;
  return { transport, customer, commerceCart: () => storedCart(transport.cartId, customer) };
};

// Half the pages load signed in, on the cart of a customer with a random address book; the
// rest on a guest cart.
async function openPage(tc, newPage, options = {}) {
  const signedIn = tc.draw(gs.booleans(), 'signed in');
  const entries = signedIn ? tc.draw(addressBook, 'address book') : null;
  const state = { ...await newPage({ entries }), signedIn, pending: [] };
  state.page = await loadCartAndCheckout(state.transport, { ...options, signedIn });
  await settle(state);
  return state;
}

// Random reordering rarely produces the one order that exposes the stale-refresh gap below,
// and a later cart refresh hides cart-side reordering on this page, so this property runs
// requests in order; the gap has its own deterministic test.
async function runPageProperty(newPage, testSettings, {
  mutate, anyMethod, clearCoupons,
} = {}) {
  await hegel.testAsync(async (tc) => {
    const state = await openPage(tc, newPage, { mutate });
    // Methods are only offered to a cart with items and a shipping address, so each case
    // starts with both.
    const page = machine({ anyMethod, clearCoupons });
    page.rules.toggleBillToShipping(tc, state);
    await page.rules.add(tc, state);
    const address = tc.draw(shippingAddress, 'address');
    await run(state, `setShippingAddress(${describe({ address })})`, () => state.page.setShippingAddress({ address }));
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
    const state = await openPage(tc, newPage);
    const { rules } = machine();
    const cartItems = SKUS.map((sku) => {
      const quantity = tc.draw(gs.integers({ minValue: 0, maxValue: MAX_DRAWN }), sku);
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

// Random sequences rarely remove every item that ships while keeping a virtual one. This fills
// a cart with both kinds, may ship it and pick a method, removes the items that ship, makes
// random changes (billing, shipping, coupons, adds) and adds an item that ships back.
async function runVirtualCart(newPage, testSettings) {
  await hegel.testAsync(async (tc) => {
    const state = await openPage(tc, newPage);
    const page = machine();
    const [virtualSku] = VIRTUAL;
    const physical = SKUS.filter((sku) => !VIRTUAL.has(sku));
    const quantity = (label) => tc.draw(gs.integers({ minValue: 1, maxValue: MAX_DRAWN }), label);
    const shipped = tc.draw(gs.arrays(gs.sampledFrom(physical), { maxSize: 2, unique: true }), 'shipped');
    const cartItems = [virtualSku, ...shipped].map((sku) => ({ sku, quantity: quantity(sku) }));
    page.rules.toggleBillToShipping(tc, state);
    await run(state, 'fill the cart', () => state.page.addProductsToCart(cartItems));
    if (shipped.length > 0 && tc.draw(gs.booleans(), 'ship first')) {
      await page.rules.setShippingAddress(tc, state);
      await page.rules.setShippingMethod(tc, state);
    }
    const lines = state.page.publishedCart().items.filter(({ sku }) => !VIRTUAL.has(sku))
      .map(({ uid }) => ({ uid, quantity: 0 }));
    if (lines.length > 0) await run(state, 'remove the items that ship', () => state.page.updateProductsFromCart(lines));
    await settledCheck(state);
    await hegel.stateful.runAsync(tc, page, state, { stepCount: 4 });
    const sku = tc.draw(gs.sampledFrom(physical), 'ship again');
    await run(state, `addProductsToCart(${sku})`, () => state.page.addProductsToCart([{ sku, quantity: quantity('quantity') }]));
    await settle(state);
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

// With bill to shipping on, checkout saves shipping and billing in one request, and Commerce
// runs the billing field even when it rejects the shipping one: on a virtual cart, or for a
// saved address that isn't the shopper's. Billing becomes a copy of the shipping address
// Commerce already has (hidden on a virtual cart). The drop-in rejects the call and publishes
// nothing, so checkout doesn't show the new billing address.
async function runRejectedBillToShipping(newPage, testSettings) {
  await hegel.testAsync(async (tc) => {
    const state = await openPage(tc, newPage);
    const [virtualSku] = VIRTUAL;
    const sku = tc.draw(gs.sampledFrom(SKUS.filter((candidate) => !VIRTUAL.has(candidate))), 'sku');
    const quantity = (label) => tc.draw(gs.integers({ minValue: 1, maxValue: MAX_DRAWN }), label);
    const virtual = tc.draw(gs.booleans(), 'virtual cart');
    state.page.setBillToShipping(false);
    await run(state, 'fill the cart', () => state.page.addProductsToCart([
      ...(virtual ? [{ sku: virtualSku, quantity: quantity(virtualSku) }] : []),
      { sku, quantity: quantity(sku) },
    ]));
    const address = tc.draw(shippingAddress, 'address');
    await run(state, 'setShippingAddress', () => state.page.setShippingAddress({ address }));
    if (virtual) {
      const { uid } = state.page.publishedCart().items.find((line) => line.sku === sku);
      await run(state, `remove ${sku}`, () => state.page.updateProductsFromCart([{ uid, quantity: 0 }]));
    }
    state.page.setBillToShipping(true);
    const own = state.signedIn ? state.customer.book.map(({ id }) => id) : [];
    const input = virtual
      ? { address: tc.draw(shippingAddress, 'new address') }
      : { customerAddressId: tc.draw(addressIdFor(state.customer).filter((id) => !own.includes(id)), 'rejected address id') };
    await run(state, `setShippingAddress(${describe(input)}) Commerce rejects`, () => state.page.setShippingAddress(input));
    await settledCheck(state);
  }, testSettings);
}

const rejectedBilling = 'checkout shows the billing address Commerce saves when it rejects a bill-to-shipping save';
test(`known gap (rejected bill to shipping): ${rejectedBilling}`, async () => {
  await knownGap(
    () => runRejectedBillToShipping(modelPage, unshrunk),
    /^checkout shows the Commerce billing address$/,
  );
});

test(`sandbox: ${rejectedBilling}`, { skip, todo: 'known drop-in gap: a rejected bill-to-shipping save is not reconciled' }, async () => {
  await runRejectedBillToShipping(sandboxPage, { ...sandboxSettings, phases: unshrunk.phases });
});

// When a cart ships again, Commerce restores the method selected before it became virtual,
// even one it no longer offers (see `settleShipping` in cart-harness.mjs). Random sequences
// rarely get there: this ships to a free shipping country, selects free shipping, makes the
// cart virtual, applies a coupon or empties it (the virtual item alone keeps free shipping),
// ships again, and makes one more change. Returns how many cases restored a method no longer
// offered.
async function runRestoredMethod(newPage, testSettings) {
  let restored = 0;
  await hegel.testAsync(async (tc) => {
    const state = await openPage(tc, newPage);
    const { rules } = machine();
    const [virtualSku] = VIRTUAL;
    const physical = SKUS.filter((sku) => !VIRTUAL.has(sku));
    const quantity = (label) => tc.draw(gs.integers({ minValue: 1, maxValue: MAX_DRAWN }), label);
    const sku = tc.draw(gs.sampledFrom(physical), 'sku');
    await run(state, 'fill the cart', () => state.page.addProductsToCart([
      { sku: virtualSku, quantity: quantity(virtualSku) }, { sku, quantity: quantity(sku) },
    ]));
    const address = tc.draw(freeShippingAddress, 'address');
    await run(state, 'setShippingAddress', () => state.page.setShippingAddress({ address }));
    await run(state, 'setShippingMethods(freeshipping)', () => state.page.setShippingMethods([
      { carrierCode: 'freeshipping', methodCode: 'freeshipping' },
    ]));
    const { uid } = state.page.publishedCart().items.find((line) => line.sku === sku);
    await run(state, `remove ${sku}`, () => state.page.updateProductsFromCart([{ uid, quantity: 0 }]));
    const change = tc.draw(gs.sampledFrom(['coupon', 'empty']), 'change');
    if (change === 'coupon') await rules.applyCoupons(tc, state);
    if (change === 'empty') {
      const { items } = state.page.publishedCart();
      const lines = items.map((line) => ({ uid: line.uid, quantity: 0 }));
      await run(state, 'empty the cart', () => state.page.updateProductsFromCart(lines));
    }
    const back = tc.draw(gs.sampledFrom(physical), 'ship again');
    await run(state, `addProductsToCart(${back})`, () => state.page.addProductsToCart([{ sku: back, quantity: quantity('quantity') }]));
    await settle(state);
    const shipping = (await state.commerceCart()).shipping_addresses[0];
    const selected = shipping?.selected_shipping_method;
    if (selected && !shipping.available_shipping_methods
      .some(({ carrier_code: code }) => code === selected.carrier_code)) {
      tc.event('restored a method no longer offered');
      restored += 1;
    }
    await settledCheck(state);
    await rules.add(tc, state);
    await settledCheck(state);
  }, testSettings);
  return restored;
}

const restoredMethod = 'checkout follows Commerce when a cart ships again with a method no longer offered';
test(restoredMethod, async () => {
  assert.ok(await runRestoredMethod(modelPage, settings) > 0, 'some case restores a method no longer offered');
});

test(`sandbox: ${restoredMethod}`, { skip }, async () => {
  await runRestoredMethod(sandboxPage, sandboxSettings);
});

const virtualCart = 'checkout follows Commerce as the cart becomes virtual and ships again';
test(virtualCart, async () => {
  await runVirtualCart(modelPage, settings);
});

test(`sandbox: ${virtualCart}`, { skip }, async () => {
  await runVirtualCart(sandboxPage, sandboxSettings);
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
  track(state.page.setShippingAddress({ address: ADDRESSES.Austin }));
  transport.deliver(await waitFor('setShippingAddressOnCartAndUseAsBilling'));
  await Promise.allSettled(state.pending);
  await deliverEvents();
  transport.deliver(transport.heldIndex('getCart'));
  await settle(state);
  assert.equal(shippingFromCommerce(await storedCart(transport.cartId))?.city, 'Austin', 'Commerce saves the address');
  await settledCheck(state);
});
