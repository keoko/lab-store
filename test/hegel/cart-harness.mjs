import { readFileSync } from 'node:fs';
import { deliverEvents, loadDropin } from './dropin-realm.mjs';

// A real ACCS sandbox cart response, so the fake backend returns what transformCart expects.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/sandbox-cart.json', import.meta.url), 'utf8'));
export const SKUS = Object.keys(fixture.items);

// A configurable product, modeled on Commerce: the shopper adds the parent SKU with a
// `selected_options` value UID, and the cart line holds the variant. The ACCS sandbox has no
// configurable products, so unlike simple products this part of the model is unchecked.
const COLOR = { uid: btoa('configurable/93'), label: 'Color' };
export const CONFIGURABLE = {
  sku: 'HEGEL-TEE',
  name: 'Hegel tee',
  values: ['Red', 'Blue', 'Green'].map((label, index) => ({
    label, uid: btoa(`configurable/93/${index + 1}`), sku: `HEGEL-TEE-${label.toUpperCase()}`,
  })),
};
const variantOf = ({ sku, selected_options: options }) => (sku === CONFIGURABLE.sku
  ? CONFIGURABLE.values.find(({ uid }) => options?.length === 1 && options[0] === uid)
  : undefined);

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

// An in-memory Commerce that follows sandbox behavior, checked by cart-model.test.mjs:
// - a line may not make the cart exceed `maxQuantity`: the cart's total before the request,
//   minus the line's old quantity, plus its new quantity. The check uses the stored cart, so
//   one add may take a cart past the limit, after which lines can only be removed;
// - addProductsToCart saves each known SKU and reports unknown ones in `user_errors`, but
//   fails as a whole, with a top-level error, if a line breaks the limit;
// - updateCartItems applies items in order. Removing an unknown or already removed line is
//   ignored; changing an unknown one stops with an error. It saves nothing if any item fails
//   or breaks the limit, yet its response cart shows the requested quantities;
// - a guest cart (`cart-1`) and a customer cart (`customer-cart`) that only the signed-in
//   customer may use; mergeCarts moves guest lines into the customer cart and deactivates
//   the guest cart, as Commerce's GetCartForUser and mergeCarts do;
// - a configurable product's variant is chosen by its parent SKU and `selected_options`, and
//   each variant is its own cart line. An add without a valid option is a `user_errors` entry.
// Responses to adds and updates can be held and delivered in any order.
const CHANGES = new Set(['ADD_PRODUCTS_TO_CART_MUTATION', 'UPDATE_PRODUCTS_FROM_CART_MUTATION']);

export function createCartBackend({
  maxQuantity = 3, holdResponses = false, customerLines = [],
} = {}) {
  let nextUid = 1;
  // Commerce uids are base64 item IDs.
  const newUid = () => btoa(String(nextUid++)); // eslint-disable-line no-plusplus
  const carts = new Map([
    ['cart-1', { lines: [], active: true, customer: false }],
    ['customer-cart', {
      lines: customerLines.map(({ sku, quantity }) => ({ uid: newUid(), sku, quantity })),
      active: true,
      customer: true,
    }],
  ]);
  const backend = {
    carts,
    signedIn: false,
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
    const template = structuredClone(fixture.items.ADB174);
    return {
      ...template,
      __typename: 'ConfigurableCartItem',
      product: { ...template.product, sku: CONFIGURABLE.sku, name: CONFIGURABLE.name },
      configurable_options: [{
        configurable_product_option_uid: COLOR.uid,
        option_label: COLOR.label,
        value_label: variant.label,
        configurable_product_option_value_uid: variant.uid,
      }],
      configured_variant: {
        uid: btoa(variant.sku),
        sku: variant.sku,
        only_x_left_in_stock: null,
        stock_status: 'IN_STOCK',
        thumbnail: template.product.thumbnail,
        price_range: template.product.price_range,
        price_tiers: [],
      },
    };
  };

  const cartJson = (cartId, lines) => {
    const items = lines.map((line) => {
      const { uid, quantity } = line;
      const template = itemJson(line);
      const price = template.prices.price.value;
      Object.assign(template.prices, {
        row_total: money(price * quantity),
        row_total_including_tax: money(price * quantity),
      });
      return { ...template, uid, quantity };
    });
    const subtotal = items.reduce((sum, item) => sum + item.prices.row_total.value, 0);
    const cart = structuredClone(fixture.cart);
    cart.id = cartId;
    cart.itemsV2.items = items;
    cart.itemsV2.total_count = items.length;
    cart.total_quantity = total(lines);
    ['subtotal_with_discount_excluding_tax', 'subtotal_including_tax', 'subtotal_excluding_tax',
      'grand_total', 'grand_total_excluding_tax']
      .filter((key) => cart.prices[key]).forEach((key) => { cart.prices[key] = money(subtotal); });
    return cart;
  };

  const failure = (field, message, category) => {
    const error = { message, path: [field], extensions: { category } };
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

  const tooMany = { code: 'UNDEFINED', message: 'You have reached the maximum amount of items.' };

  const resolvers = {
    STORE_CONFIG_QUERY: () => ({ data: { storeConfig: fixture.storeConfig } }),
    CREATE_GUEST_CART_MUTATION: () => {
      if (backend.signedIn) return failure('createGuestCart', 'Use `Query.customerCart` for logged in customer.', 'graphql-already-exists');
      const cartId = `cart-${carts.size}`;
      carts.set(cartId, { lines: [], active: true, customer: false });
      backend.guestCartId = cartId;
      return { data: { createGuestCart: { cart: { id: cartId } } } };
    },
    GUEST_CART_QUERY: ({ cartId }) => {
      const { cart, error } = cartForUser(cartId, 'cart');
      return error ?? { data: { cart: cartJson(cartId, cart.lines) } };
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
      const before = total(cart.lines);
      // The line each item lands on: its own SKU, or the variant its options select.
      const lineSku = (item) => variantOf(item)?.sku
        ?? (fixture.items[item.sku] ? item.sku : undefined);
      const requested = {};
      cartItems.forEach((item) => {
        const sku = lineSku(item);
        if (sku) requested[sku] = (requested[sku] ?? 0) + item.quantity;
      });
      if (Object.values(requested).some((quantity) => before + quantity > maxQuantity)) {
        return failure('addProductsToCart', tooMany.message, 'graphql-input');
      }
      const userErrors = [];
      cartItems.forEach((item) => {
        const sku = lineSku(item);
        if (!sku) {
          userErrors.push(item.sku === CONFIGURABLE.sku
            ? { code: 'UNDEFINED', message: 'You need to choose options for your item.' }
            : { code: 'PRODUCT_NOT_FOUND', message: `Could not find a product with SKU "${item.sku}"` });
          return;
        }
        const line = cart.lines.find((candidate) => candidate.sku === sku);
        if (line) line.quantity += item.quantity;
        else {
          const variant = variantOf(item);
          cart.lines.push({
            uid: newUid(), sku, quantity: item.quantity, ...(variant && { variant }),
          });
        }
      });
      return {
        data: {
          addProductsToCart: { cart: cartJson(cartId, cart.lines), user_errors: userErrors },
        },
        committed: userErrors.length < cartItems.length,
        errors: userErrors,
      };
    },
    UPDATE_PRODUCTS_FROM_CART_MUTATION: ({ cartId, cartItems }) => {
      const { cart, error: accessError } = cartForUser(cartId, 'updateCartItems');
      if (accessError) return accessError;
      const before = total(cart.lines);
      const requested = structuredClone(cart.lines);
      const removed = new Set();
      let error = null;
      let overLimit = false;
      cartItems.every(({ cart_item_uid: uid, quantity }) => {
        if (removed.has(uid)) return true;
        const index = requested.findIndex((line) => line.uid === uid);
        if (quantity === 0) {
          if (index >= 0) requested.splice(index, 1);
          removed.add(uid);
          return true;
        }
        if (index < 0) {
          error = { code: 'COULD_NOT_FIND_CART_ITEM', message: `Could not find cart item with id: ${atob(uid)}.` };
          return false;
        }
        const old = cart.lines.find((line) => line.uid === uid).quantity;
        if (before - old + quantity > maxQuantity) overLimit = true;
        requested[index].quantity = quantity;
        return true;
      });
      if (!error && overLimit) error = tooMany;
      if (!error) cart.lines = requested;
      return {
        data: {
          updateCartItems: { cart: cartJson(cartId, requested), errors: error ? [error] : [] },
        },
        committed: !error,
        errors: error ? [error] : [],
      };
    },
  };

  backend.fetch = (url, init = {}) => {
    const { query, variables = {} } = init.body
      ? JSON.parse(init.body)
      : { query: new URL(url).searchParams.get('query') };
    const operation = query.match(/(?:mutation|query)\s+(\w+)/)?.[1];
    const resolver = resolvers[operation];
    if (!resolver) return Promise.reject(new Error(`Unexpected GraphQL operation: ${operation}`));
    const tracked = CHANGES.has(operation);
    const fault = tracked ? (backend.faults.shift() ?? 'none') : 'none';
    const request = {
      operation, variables, fault, committed: false, errors: [],
    };
    if (tracked) backend.requests.push(request);
    if (fault === 'network-before-commit') return Promise.reject(new TypeError('Failed to fetch'));
    const {
      data, graphqlErrors, committed = false, errors = [],
    } = resolver(variables);
    Object.assign(request, { committed, errors });
    const body = JSON.stringify({ data, ...(graphqlErrors && { errors: graphqlErrors }) });
    const response = () => new Response(body, { headers: { 'content-type': 'application/json' } });
    if (!holdResponses || !tracked) return Promise.resolve(response());
    return new Promise((resolve) => { backend.held.push(() => resolve(response())); });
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
