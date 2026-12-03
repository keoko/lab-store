import { readFileSync } from 'node:fs';
import * as gs from '@hegeldev/hegel/generators';
import { deliverEvents, loadDropin } from './dropin-realm.mjs';
import {
  addressErrors, billingFromShipping, cartAddress, storedShippingAddress,
} from './checkout-harness.mjs';

// A real ACCS sandbox cart response, so the fake backend returns what transformCart expects.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/sandbox-cart.json', import.meta.url), 'utf8'));
export const SKUS = Object.keys(fixture.items);
// virtual1 ($25) is the sandbox's only virtual product: it never ships.
export const VIRTUAL = new Set(SKUS.filter((sku) => fixture.items[sku].__typename === 'VirtualCartItem'));
const physicalUnits = (lines) => lines
  .reduce((sum, { sku, quantity }) => sum + (VIRTUAL.has(sku) ? 0 : quantity), 0);
// An empty cart is not virtual.
export const isVirtual = (lines) => lines.length > 0 && lines.every(({ sku }) => VIRTUAL.has(sku));

// BOMBADIL-TEE, a configurable product on the ACCS sandbox: the shopper adds the parent SKU
// with one `selected_options` value UID per option, and the cart line holds the variant.
// Options are in the order Commerce lists them on cart lines; Blue-L is out of stock.
const SIZE = {
  uid: 'Y29uZmlndXJhYmxlLzIxOS8yMDk=',
  label: 'Size',
  values: [
    { label: 'S', uid: 'Y29uZmlndXJhYmxlLzIwOS8xMw==' },
    { label: 'M', uid: 'Y29uZmlndXJhYmxlLzIwOS8xNA==' },
    { label: 'L', uid: 'Y29uZmlndXJhYmxlLzIwOS8xNQ==' },
  ],
};
const COLOR = {
  uid: 'Y29uZmlndXJhYmxlLzIxOS85Mw==',
  label: 'Color',
  values: [
    { label: 'Red', uid: 'Y29uZmlndXJhYmxlLzkzLzE2' },
    { label: 'Blue', uid: 'Y29uZmlndXJhYmxlLzkzLzE3' },
  ],
};
export const CONFIGURABLE = {
  sku: 'BOMBADIL-TEE',
  options: [SIZE, COLOR],
  variants: COLOR.values.flatMap((color) => SIZE.values.map((size) => ({
    sku: `BOMBADIL-TEE-${color.label}-${size.label}`,
    values: [size, color],
    selections: [size.uid, color.uid],
    inStock: !(color.label === 'Blue' && size.label === 'L'),
  }))),
};
// Percent-off coupons that exist on the ACCS sandbox as rules with no conditions;
// cart-model.test.mjs checks them against Commerce. Labels are the ones the sandbox reports.
export const COUPONS = {
  '10-OFF': { percent: 10, label: '10% off' },
  HEGEL25: { percent: 25, label: 'HEGEL25' },
};
// Shipping methods as configured on the ACCS sandbox; shipping-model.test.mjs checks them
// against Commerce. Free Shipping ships to a few countries once the subtotal after discount
// reaches a minimum; Flat Rate ships anywhere at a price per item. Commerce lists them in
// this order.
export const SHIPPING = {
  freeshipping: {
    title: 'Free Shipping', method: 'Free', countries: ['US', 'CA', 'DE'], minimumSubtotal: 25,
  },
  flatrate: { title: 'Flat Rate', method: 'Fixed', perItem: 5 },
};
const shippingMethodJson = (carrier, amount) => ({
  carrier_code: carrier,
  carrier_title: SHIPPING[carrier].title,
  method_code: carrier,
  method_title: SHIPPING[carrier].method,
  amount: { currency: 'USD', value: amount },
  price_excl_tax: { currency: 'USD', value: amount },
  price_incl_tax: { currency: 'USD', value: amount },
  available: true,
  error_message: '',
});
const selectedMethodJson = (method) => Object.fromEntries(Object.entries(method)
  .filter(([key]) => !['available', 'error_message'].includes(key)));
// The methods Commerce offers a cart with `quantity` physical items shipped to `country`. The
// free shipping minimum counts virtual items too.
export function shippingRates(country, quantity, subtotalWithDiscount) {
  if (quantity === 0) return [];
  const { freeshipping, flatrate } = SHIPPING;
  return [
    ...(freeshipping.countries.includes(country)
      && subtotalWithDiscount >= freeshipping.minimumSubtotal
      ? [shippingMethodJson('freeshipping', 0)] : []),
    shippingMethodJson('flatrate', flatrate.perItem * quantity),
  ];
}
// Commerce matches codes case-insensitively and reports the stored code.
const couponCode = (code) => Object.keys(COUPONS)
  .find((known) => known.toUpperCase() === code.toUpperCase());
const MAX_COUPONS = 1;
const cents = (value) => Math.round(value * 100) / 100;

// `selected_options` for an add of CONFIGURABLE: usually one value per option, in any order,
// but an option may have no value or several (repeats included), or an unknown UID added.
export const selectedOptions = gs.composite((tc) => {
  const uids = CONFIGURABLE.options.flatMap((option) => {
    const count = tc.draw(gs.sampledFrom([1, 1, 1, 1, 0, 2]), `${option.label} count`);
    return Array.from({ length: count }, (_, index) => tc.draw(gs.sampledFrom(option.values), `${option.label} ${index}`).uid);
  });
  if (tc.draw(gs.integers({ minValue: 0, maxValue: 9 }), 'unknown') === 0) uids.push(btoa('configurable/93/99'));
  return tc.draw(gs.permutations(uids), 'order');
});

// `selected_options` that Commerce saves: an in-stock variant's values, in any order.
export const salableOptions = gs.composite((tc) => {
  const variant = tc.draw(gs.sampledFrom(CONFIGURABLE.variants.filter(({ inStock }) => inStock)), 'variant');
  return tc.draw(gs.permutations(variant.selections), 'order');
});

// The variant an add selects. Commerce ignores the order and repeats; an option given several
// values takes the last one listed (the highest value id). An unknown UID or an option with
// no value selects nothing.
const KNOWN_VALUES = new Set(CONFIGURABLE.options
  .flatMap(({ values }) => values.map(({ uid }) => uid)));
const variantOf = ({ sku, selected_options: selected = [] }) => {
  if (sku !== CONFIGURABLE.sku || selected.some((uid) => !KNOWN_VALUES.has(uid))) return undefined;
  const picked = CONFIGURABLE.options
    .map(({ values }) => values.filter(({ uid }) => selected.includes(uid)).at(-1)?.uid);
  return CONFIGURABLE.variants
    .find(({ selections }) => selections.every((uid, index) => uid === picked[index]));
};

// Loads the cart drop-in into a fresh realm with its event listeners mounted, as on a page,
// and publishes the backend's current cart like the initial page load does.
export async function loadCart({ fetch, mutate, cartId = 'cart-1' }) {
  const { api, load } = loadDropin('storefront-cart/api.js', { fetch, mutate });
  const { events } = load('tools/event-bus.js');
  api.setEndpoint('https://commerce.test/graphql');
  api.config.setConfig({ disableGuestCart: false });
  api.initialize.listeners();
  api.s.cartId = cartId;
  await api.refreshCart();
  await deliverEvents();
  return {
    addProductsToCart: api.addProductsToCart,
    updateProductsFromCart: api.updateProductsFromCart,
    applyCouponsToCart: api.applyCouponsToCart,
    // What cart containers render.
    publishedCart: () => events.lastPayload('cart/data') ?? null,
    // What the next updateProductsFromCart call builds its request from.
    persistedCart: () => api.getCartDataFromCache(),
    // The storefront sets the customer token, then the auth drop-in announces the sign-in.
    signIn: () => events.emit('authenticated', true),
    state: api.s,
  };
}

const money = (value) => ({ currency: 'USD', value });
const total = (lines) => lines.reduce((sum, { quantity }) => sum + quantity, 0);
// Commerce's default "Maximum Qty Allowed in Shopping Cart": the most units one line may hold.
// Stock is lower (the sandbox has hundreds of each product) and changes as orders are placed,
// so the model leaves it out and tests draw quantities below it or above this maximum.
export const MAX_LINE_QUANTITY = 10000;
// Quantities a line can take: a few units, or more than the maximum (rejected before stock).
export const lineQuantities = (minValue = 1) => gs.oneOf(
  gs.integers({ minValue, maxValue: 4 }),
  gs.integers({ minValue: MAX_LINE_QUANTITY + 1, maxValue: 2 * MAX_LINE_QUANTITY }),
);

// An in-memory Commerce that follows sandbox behavior, checked by cart-model.test.mjs:
// - a line may hold at most `maxLineQuantity` units; the cart's total is not limited;
// - addProductsToCart applies items in order and saves each one it can. An unknown SKU, or an
//   item that would take its line past the maximum, is reported in `user_errors` and skipped;
// - updateCartItems applies items in order. Removing an unknown or already removed line is
//   ignored, and later items for a removed line are skipped; changing a line that was never
//   in the cart, or past the maximum, stops with an error. It saves nothing if any item
//   fails, yet its response cart shows the items before the failing one as requested;
// - a guest cart (`cart-1`) and a customer cart (`customer-cart`) that only the signed-in
//   customer may use; mergeCarts moves guest lines into the customer cart and deactivates
//   the guest cart, as Commerce's GetCartForUser and mergeCarts do. A customer cart's email
//   is the customer's; a guest cart has none until one is set. Addresses saved on a customer
//   cart stay out of the address book;
// - a configurable product's variant is chosen by its parent SKU and `selected_options`, and
//   each variant is its own cart line. An add without one value per option, or of an
//   out-of-stock variant, is a `user_errors` entry.
// Responses to adds and updates can be held and delivered in any order.
const CHANGES = new Set(['ADD_PRODUCTS_TO_CART_MUTATION', 'UPDATE_PRODUCTS_FROM_CART_MUTATION',
  'APPLY_COUPONS_TO_CART_MUTATION', 'setShippingAddressOnCart',
  'setShippingAddressOnCartAndUseAsBilling', 'setShippingMethodsOnCart', 'setBillingAddress']);

// Whether a request asks for the offered methods before the selected one and, unless it is a
// mutation (whose response always has totals collected), collects totals (the cart's or an
// item's `prices`) before its shipping addresses. Only then does Commerce reprice a restored
// method (see `settleShipping`).
const repricesSelectedMethod = (query) => {
  const shipping = query.indexOf('shipping_addresses');
  const prices = query.search(/\bprices\s*\{/);
  const available = query.indexOf('available_shipping_methods', shipping);
  const selected = query.indexOf('selected_shipping_method', shipping);
  const totalsFirst = /^\s*mutation\b/.test(query) || (prices >= 0 && prices < shipping);
  return shipping >= 0 && totalsFirst && available >= 0 && available < selected;
};

export const CUSTOMER_EMAIL = 'shopper@example.com';

// The error Commerce returns for a restored method it no longer offers (see `settleShipping`).
const BROKEN_METHOD = { message: 'Internal server error', extensions: { service: 'core_saas' } };

export function createCartBackend({
  maxLineQuantity = MAX_LINE_QUANTITY, holdResponses = false, customerLines = [],
  signedIn = false,
} = {}) {
  let nextUid = 1;
  // Commerce uids are base64 item IDs.
  const newUid = () => btoa(String(nextUid++)); // eslint-disable-line no-plusplus
  const carts = new Map([
    ['cart-1', {
      lines: [], active: true, customer: false, coupons: [],
    }],
    ['customer-cart', {
      coupons: [],
      lines: customerLines.map(({ sku, quantity }) => ({ uid: newUid(), sku, quantity })),
      active: true,
      customer: true,
    }],
  ]);
  const backend = {
    carts,
    signedIn,
    faults: [],
    requests: [],
    merges: [],
    held: [],
    // The cart the shopper is using: the customer cart once signed in.
    guestCartId: 'cart-1',
    get lines() { return carts.get(this.signedIn ? 'customer-cart' : this.guestCartId).lines; },
  };

  const itemJson = ({ sku, variant }) => {
    if (!variant) return structuredClone(fixture.items[sku]);
    const template = structuredClone(fixture.configurableItem);
    template.configurable_options = variant.values.map((value, index) => ({
      configurable_product_option_uid: CONFIGURABLE.options[index].uid,
      option_label: CONFIGURABLE.options[index].label,
      value_label: value.label,
      configurable_product_option_value_uid: value.uid,
    }));
    const { configured_variant: configured } = template;
    Object.assign(configured, {
      uid: btoa(variant.sku),
      sku: variant.sku,
      thumbnail: { ...configured.thumbnail, label: `${template.product.name}-${variant.values[1].label}-${variant.values[0].label}` },
    });
    return template;
  };

  // Each line's discount is rounded half up to cents; the cart's discount is their sum.
  const priced = (coupon, lines) => {
    const discountOf = (rowTotal) => (coupon
      ? cents((rowTotal * COUPONS[coupon].percent) / 100) : 0);
    const discountJson = (value) => [{
      amount: money(value), label: COUPONS[coupon].label, coupon: { code: coupon }, applied_to: 'ITEM',
    }];
    const items = lines.map((line) => {
      const { uid, quantity } = line;
      const template = itemJson(line);
      const rowTotal = cents(template.prices.price.value * quantity);
      const discount = discountOf(rowTotal);
      Object.assign(template.prices, {
        row_total: money(rowTotal),
        row_total_including_tax: money(rowTotal),
        total_item_discount: money(discount),
        discounts: coupon && discount > 0 ? discountJson(discount) : null,
      });
      return { ...template, uid, quantity };
    });
    const subtotal = cents(items.reduce((sum, item) => sum + item.prices.row_total.value, 0));
    const discount = cents(items
      .reduce((sum, item) => sum + item.prices.total_item_discount.value, 0));
    return {
      items, subtotal, discount, discountJson,
    };
  };

  // The methods Commerce offers for the cart's shipping address and the given lines.
  const ratesFor = (cart, lines) => {
    if (!cart.shipping || isVirtual(lines)) return [];
    const { subtotal, discount } = priced(cart.coupons[0], lines);
    const afterDiscount = cents(subtotal - discount);
    return shippingRates(cart.shipping.country_code, physicalUnits(lines), afterDiscount);
  };
  // After a change to a cart with lines, Commerce drops a selected method it no longer offers;
  // it does not select it again when it comes back. An empty cart keeps its method and the
  // method's last rate (`methodPrice`). A virtual cart hides its address and method and leaves
  // them as they were (`hidden`), even if the cart is then emptied. When it ships again, both
  // come back, and until the next change the method's amount (and the grand total) keep the
  // rate from before (`staleAmount`). So do its prices with and without tax, unless the
  // request reprices it (see `repricesSelectedMethod`); checkout's queries never do. If the
  // method is no longer offered (`brokenMethod`), until the next change Commerce still reports
  // it as selected at its old rate, but a request that reprices it gets no selected method
  // and an internal error; the next change clears it. A saved billing address, plain or
  // same as shipping, is such a change.
  const settleShipping = (cart) => {
    cart.staleAmount = undefined;
    cart.brokenMethod = false;
    if (isVirtual(cart.lines)) cart.hidden = true;
    if (cart.lines.length === 0 || isVirtual(cart.lines)) return;
    const { hidden } = cart;
    cart.hidden = false;
    if (!cart.method) return;
    const rate = ratesFor(cart, cart.lines).find(({ carrier_code: code }) => code === cart.method);
    if (!rate) {
      if (hidden) Object.assign(cart, { brokenMethod: true, staleAmount: cart.methodPrice });
      else cart.method = null;
      return;
    }
    if (hidden) cart.staleAmount = cart.methodPrice;
    cart.methodPrice = rate.amount.value;
  };

  let repriced = false;
  let brokenRead = false;
  const cartJson = (cartId, lines) => {
    const stored = carts.get(cartId);
    if (stored.brokenMethod && repriced) brokenRead = true;
    const [coupon] = stored.coupons;
    const {
      items, subtotal, discount, discountJson,
    } = priced(coupon, lines);
    const virtual = isVirtual(lines);
    const rates = lines.length > 0 ? ratesFor(stored, lines) : [];
    // An empty cart shows its selected method at no cost, though its prices with and without
    // tax stay at the last rate.
    const offered = rates.find(({ carrier_code: code }) => code === stored.method);
    const selected = stored.method && !virtual && (lines.length === 0
      ? {
        ...shippingMethodJson(stored.method, stored.methodPrice),
        amount: money(0),
      }
      : (stored.brokenMethod && !repriced && shippingMethodJson(stored.method, stored.staleAmount))
      || (!stored.brokenMethod && offered && {
        ...offered,
        ...(stored.staleAmount !== undefined && {
          amount: money(stored.staleAmount),
          ...(!repriced && {
            price_excl_tax: money(stored.staleAmount),
            price_incl_tax: money(stored.staleAmount),
          }),
        }),
      }));
    const shippingAmount = selected ? selected.amount.value : 0;
    const cart = structuredClone(fixture.cart);
    cart.id = cartId;
    cart.is_virtual = virtual;
    cart.itemsV2.items = items;
    cart.itemsV2.total_count = items.length;
    cart.total_quantity = total(lines);
    ['subtotal_including_tax', 'subtotal_excluding_tax']
      .forEach((key) => { cart.prices[key] = money(subtotal); });
    cart.prices.subtotal_with_discount_excluding_tax = money(cents(subtotal - discount));
    ['grand_total', 'grand_total_excluding_tax']
      .forEach((key) => { cart.prices[key] = money(cents(subtotal - discount + shippingAmount)); });
    cart.prices.discounts = discount > 0 ? discountJson(discount) : null;
    cart.applied_coupons = coupon ? [{ code: coupon }] : null;
    Object.assign(cart, {
      email: stored.customer ? CUSTOMER_EMAIL : null,
      billing_address: stored.billing ? cartAddress(stored.billing) : null,
      available_payment_methods: [],
      selected_payment_method: { code: '', title: '', purchase_order_number: null },
    });
    cart.shipping_addresses = stored.shipping && !virtual ? [{
      ...cartAddress(stored.shipping),
      same_as_billing: false,
      available_shipping_methods: rates,
      selected_shipping_method: selected ? selectedMethodJson(selected) : null,
    }] : [];
    return cart;
  };

  const failure = (field, message, category) => {
    const error = { message, path: [field], ...(category && { extensions: { category } }) };
    return { data: { [field]: null }, graphqlErrors: [error], errors: [error] };
  };

  // Commerce's GetCartForUser: the cart must exist, be active and belong to the caller.
  const cartForUser = (cartId, field) => {
    const cart = carts.get(cartId);
    if (!cart) return { error: failure(field, `Could not find a cart with ID "${cartId}"`, 'graphql-no-such-entity') };
    if (!cart.active) return { error: failure(field, "The cart isn't active.", 'graphql-no-such-entity') };
    if (cart.customer !== backend.signedIn) {
      return { error: failure(field, `The current user cannot perform operations on cart "${cartId}"`, 'graphql-authorization') };
    }
    return { cart };
  };

  const overMaximum = 'The requested qty exceeds the maximum qty allowed in shopping cart';

  const resolvers = {
    STORE_CONFIG_QUERY: () => ({ data: { storeConfig: fixture.storeConfig } }),
    getStoreConfig: () => ({ data: { storeConfig: fixture.storeConfig } }),
    getCart: ({ cartId }) => {
      const { cart, error } = cartForUser(cartId, 'cart');
      return error ?? { data: { cart: cartJson(cartId, cart.lines) } };
    },
    CREATE_GUEST_CART_MUTATION: () => {
      if (backend.signedIn) return failure('createGuestCart', 'Use `Query.customerCart` for logged in customer.', 'graphql-already-exists');
      const cartId = `cart-${carts.size}`;
      carts.set(cartId, {
        lines: [], active: true, customer: false, coupons: [],
      });
      backend.guestCartId = cartId;
      return { data: { createGuestCart: { cart: { id: cartId } } } };
    },
    GUEST_CART_QUERY: ({ cartId }) => {
      const { cart, error } = cartForUser(cartId, 'cart');
      return error ?? { data: { cart: cartJson(cartId, cart.lines) } };
    },
    // Checkout's read of the customer cart.
    getCustomerCart: () => {
      if (!backend.signedIn) return failure('customerCart', "The current customer isn't authorized.", 'graphql-authorization');
      return { data: { cart: cartJson('customer-cart', carts.get('customer-cart').lines) } };
    },
    CUSTOMER_CART_QUERY: () => {
      if (!backend.signedIn) return failure('customer', "The current customer isn't authorized.", 'graphql-authorization');
      return { data: { customer: { addresses: [] }, cart: cartJson('customer-cart', carts.get('customer-cart').lines) } };
    },
    MERGE_CARTS_MUTATION: ({ guestCartId, customerCartId }) => {
      if (!backend.signedIn) return failure('mergeCarts', "The current customer isn't authorized.", 'graphql-authorization');
      const guest = carts.get(guestCartId);
      if (!guest) return failure('mergeCarts', `Could not find a cart with ID "${guestCartId}"`, 'graphql-no-such-entity');
      if (!guest.active) return failure('mergeCarts', "The cart isn't active.", 'graphql-no-such-entity');
      const destination = carts.get(customerCartId);
      guest.lines.forEach(({ sku, quantity, variant }) => {
        const line = destination.lines.find((candidate) => candidate.sku === sku);
        if (line) line.quantity += quantity;
        else {
          destination.lines.push({
            uid: newUid(), sku, quantity, ...(variant && { variant }),
          });
        }
      });
      guest.active = false;
      backend.merges.push({ guestCartId, customerCartId });
      return { data: { mergeCarts: cartJson(customerCartId, destination.lines) } };
    },
    ADD_PRODUCTS_TO_CART_MUTATION: ({ cartId, cartItems }) => {
      const { cart, error } = cartForUser(cartId, 'addProductsToCart');
      if (error) return error;
      // The line each item lands on: its own SKU, or the variant its options select.
      const lineSku = (item) => {
        if (item.sku !== CONFIGURABLE.sku) return fixture.items[item.sku] ? item.sku : undefined;
        const variant = variantOf(item);
        return variant?.inStock ? variant.sku : undefined;
      };
      const userErrors = [];
      cartItems.forEach((item) => {
        const sku = lineSku(item);
        if (!sku) {
          if (item.sku !== CONFIGURABLE.sku) {
            userErrors.push({ code: 'PRODUCT_NOT_FOUND', message: `Could not find a product with SKU "${item.sku}"` });
          } else if (variantOf(item)) {
            userErrors.push({ code: 'NOT_SALABLE', message: 'There are no source items with the in stock status' });
          } else {
            userErrors.push({ code: 'REQUIRED_PARAMETER_MISSING', message: 'You need to choose options for your item.' });
          }
          return;
        }
        const line = cart.lines.find((candidate) => candidate.sku === sku);
        if ((line?.quantity ?? 0) + item.quantity > maxLineQuantity) {
          userErrors.push({ code: 'UNDEFINED', message: overMaximum });
          return;
        }
        if (line) line.quantity += item.quantity;
        else {
          const variant = variantOf(item);
          cart.lines.push({
            uid: newUid(), sku, quantity: item.quantity, ...(variant && { variant }),
          });
        }
      });
      settleShipping(cart);
      return {
        data: {
          addProductsToCart: { cart: cartJson(cartId, cart.lines), user_errors: userErrors },
        },
        committed: userErrors.length < cartItems.length,
        errors: userErrors,
      };
    },
    APPLY_COUPONS_TO_CART_MUTATION: ({ cartId, couponCodes, type }) => {
      const field = 'applyCouponsToCart';
      const { cart, error } = cartForUser(cartId, field);
      if (error) return error;
      // REPLACE counts the codes as sent. APPEND counts the applied coupons plus the distinct
      // codes sent (case-sensitive) that aren't applied yet (case-insensitive).
      const applied = new Set(cart.coupons);
      const added = [...new Set(couponCodes)].filter((code) => !applied.has(couponCode(code)));
      const count = type === 'REPLACE' ? couponCodes.length : applied.size + added.length;
      if (count > MAX_COUPONS) {
        return failure(field, 'Maximum allowed number of applied coupons was exceeded.', 'graphql-no-such-entity');
      }
      if (cart.lines.length === 0 && couponCodes.length > 0) {
        return failure(field, 'Cart does not contain products.', 'graphql-no-such-entity');
      }
      const unknown = [...new Set(couponCodes)].filter((code) => !couponCode(code));
      if (unknown.length > 0) {
        const list = unknown.map((code) => `"${code}"`).join(', ');
        return failure(field, `The following coupon codes could not be applied: ${list}.`, 'graphql-no-such-entity');
      }
      const codes = (type === 'REPLACE' ? couponCodes : added).map(couponCode);
      cart.coupons = [...new Set([...(type === 'REPLACE' ? [] : cart.coupons), ...codes])];
      settleShipping(cart);
      return { data: { [field]: { cart: cartJson(cartId, cart.lines) } }, committed: true };
    },
    UPDATE_PRODUCTS_FROM_CART_MUTATION: ({ cartId, cartItems }) => {
      const { cart, error: accessError } = cartForUser(cartId, 'updateCartItems');
      if (accessError) return accessError;
      const requested = structuredClone(cart.lines);
      const removed = new Set();
      let error = null;
      cartItems.every(({ cart_item_uid: uid, quantity }) => {
        if (removed.has(uid)) return true;
        const index = requested.findIndex((line) => line.uid === uid);
        if (quantity === 0) {
          if (index >= 0) {
            requested.splice(index, 1);
            removed.add(uid);
          }
          return true;
        }
        if (index < 0) {
          error = { code: 'COULD_NOT_FIND_CART_ITEM', message: `Could not find cart item with id: ${atob(uid)}.` };
          return false;
        }
        if (quantity > maxLineQuantity) {
          error = { code: 'INSUFFICIENT_STOCK', message: `Could not update the product with SKU ${requested[index].sku}: ${overMaximum}` };
          return false;
        }
        requested[index].quantity = quantity;
        return true;
      });
      if (!error) cart.lines = requested;
      // Emptying the cart drops its coupons.
      if (!error && requested.length === 0) cart.coupons = [];
      settleShipping(cart);
      return {
        data: {
          updateCartItems: { cart: cartJson(cartId, requested), errors: error ? [error] : [] },
        },
        committed: !error,
        errors: error ? [error] : [],
      };
    },
    // Only addresses Commerce accepts are modeled here; checkout-harness.mjs models the rest.
    setShippingAddressOnCart: ({ cartId, shippingAddress: { address } }) => {
      const field = 'setShippingAddressesOnCart';
      const { cart, error } = cartForUser(cartId, field);
      if (error) return error;
      if (isVirtual(cart.lines)) return failure(field, 'Shipping address is not allowed on cart: cart contains no items for shipment.', 'graphql-no-such-entity');
      cart.shipping = storedShippingAddress(address, cart.shipping);
      settleShipping(cart);
      return { data: { [field]: { cart: cartJson(cartId, cart.lines) } }, committed: true };
    },
    // Checkout's save when billing is the shipping address: the billing field runs even when
    // the shipping field fails. On a virtual cart the shipping field fails, and the billing
    // field copies the address hidden since the cart became virtual, if there is one.
    setShippingAddressOnCartAndUseAsBilling: (variables) => {
      const shipping = resolvers.setShippingAddressOnCart(variables);
      const { cart } = cartForUser(variables.cartId, 'setBillingAddressOnCart');
      const billing = cart?.shipping
        ? resolvers.setBillingAddress({ ...variables, billingAddress: { same_as_shipping: true } })
        : { data: { setBillingAddressOnCart: null } };
      return {
        ...shipping,
        data: { ...billing.data, ...shipping.data },
        committed: Boolean(shipping.committed || billing.committed),
      };
    },
    // Billing addresses are validated as in checkout-harness.mjs; Commerce reports each error
    // in its own entry, with an empty path.
    setBillingAddress: ({ cartId, billingAddress }) => {
      const field = 'setBillingAddressOnCart';
      const { cart, error } = cartForUser(cartId, field);
      if (error) return error;
      if (billingAddress.same_as_shipping) {
        if (!cart.shipping) return failure(field, 'Could not use the "same_as_shipping" option, because the shipping address has not been set.', 'graphql-input');
        cart.billing = billingFromShipping(cart.shipping);
      } else {
        const errors = addressErrors(billingAddress.address, 'billing')
          .map((message) => ({ message, path: [], extensions: { category: 'graphql-input' } }));
        if (errors.length) return { data: { [field]: null }, graphqlErrors: errors, errors };
        cart.billing = storedShippingAddress(billingAddress.address);
      }
      settleShipping(cart);
      return { data: { [field]: { cart: cartJson(cartId, cart.lines) } }, committed: true };
    },
    // A method Commerce doesn't offer fails, and clears the one selected before.
    setShippingMethodsOnCart: ({ cartId, shippingMethods }) => {
      const field = 'setShippingMethodsOnCart';
      const invalid = (message) => failure(field, message, 'graphql-input');
      if (shippingMethods.length === 0) return invalid('Required parameter "shipping_methods" is missing');
      if (shippingMethods.length > 1) return invalid('You cannot specify multiple shipping methods.');
      const { cart, error } = cartForUser(cartId, field);
      if (error) return error;
      if (cart.lines.length === 0) return invalid("The shipping method can't be set for an empty cart. Add an item to cart and try again.");
      if (!cart.shipping) return invalid('The shipping address is missing. Set the address and try again.');
      // A virtual cart accepts any method and keeps the one hidden with its address.
      if (isVirtual(cart.lines)) {
        return { data: { [field]: { cart: cartJson(cartId, cart.lines) } }, committed: true };
      }
      const [{ carrier_code: carrier, method_code: method }] = shippingMethods;
      if (!ratesFor(cart, cart.lines).some(({ carrier_code: c, method_code: m }) => c === carrier
        && m === method)) {
        cart.method = null;
        return {
          ...failure(field, `Carrier with such method not found: ${carrier}, ${method}`, 'graphql-no-such-entity'),
          committed: true,
        };
      }
      cart.method = carrier;
      settleShipping(cart);
      return { data: { [field]: { cart: cartJson(cartId, cart.lines) } }, committed: true };
    },
  };

  backend.fetch = (url, init = {}) => {
    const { query, variables = {} } = init.body
      ? JSON.parse(init.body)
      : { query: new URL(url).searchParams.get('query') };
    const operation = query.match(/(?:mutation|query)\s+(\w+)/)?.[1];
    const resolver = resolvers[operation];
    repriced = repricesSelectedMethod(query);
    brokenRead = false;
    if (!resolver) return Promise.reject(new Error(`Unexpected GraphQL operation: ${operation}`));
    const tracked = CHANGES.has(operation);
    const fault = tracked ? (backend.faults.shift() ?? 'none') : 'none';
    const request = {
      operation, variables, fault, committed: false, errors: [],
    };
    if (tracked) backend.requests.push(request);
    if (fault === 'network-before-commit') return Promise.reject(new TypeError('Failed to fetch'));
    const result = resolver(variables);
    const { data, committed = false, errors = [] } = result;
    const graphqlErrors = brokenRead && query.includes('selected_shipping_method')
      ? [...(result.graphqlErrors ?? []), BROKEN_METHOD]
      : result.graphqlErrors;
    Object.assign(request, { committed, errors });
    if (fault === 'network-after-commit') return Promise.reject(new TypeError('Failed to fetch'));
    const body = JSON.stringify({ data, ...(graphqlErrors && { errors: graphqlErrors }) });
    const response = () => new Response(body, { headers: { 'content-type': 'application/json' } });
    if (!holdResponses || !tracked) return Promise.resolve(response());
    return new Promise((resolve) => { backend.held.push(() => resolve(response())); });
  };

  // The shopper's cart as Commerce would return it now.
  // As a query that doesn't reprice the selected method, as checkout's, would see it.
  backend.cartJson = () => {
    const cartId = backend.signedIn ? 'customer-cart' : backend.guestCartId;
    repriced = false;
    return cartJson(cartId, carts.get(cartId).lines);
  };
  // Delivers the held response at `index` (in send order).
  backend.deliver = (index) => backend.held.splice(index, 1)[0]();
  return backend;
}

// Cart identity as shoppers see it: SKU quantities and totals.
const shopperView = (items) => {
  const lines = Object.fromEntries(items.map(({ sku, quantity }) => [sku, quantity]));
  return { lines, totalQuantity: total(items) };
};

export const cartFromBackend = (backend) => shopperView(backend.lines);
export const cartFromModel = (cart) => shopperView(cart?.items ?? []);

// Prices as shoppers see them: applied coupons, discount and grand total.
const discountTotal = (discounts) => cents((discounts ?? [])
  .reduce((sum, { amount }) => sum + amount.value, 0));
export const pricesFromBackend = (backend) => {
  const { applied_coupons: coupons, prices } = backend.cartJson();
  return {
    coupons: (coupons ?? []).map(({ code }) => code),
    discount: discountTotal(prices.discounts),
    grandTotal: prices.grand_total.value,
  };
};
export const pricesFromModel = (cart) => ({
  coupons: (cart?.appliedCoupons ?? []).map(({ code }) => code),
  discount: discountTotal(cart?.appliedDiscounts),
  grandTotal: cart?.total?.includingTax?.value ?? 0,
});
