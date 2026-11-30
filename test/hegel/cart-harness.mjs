import { readFileSync } from 'node:fs';
import { deliverEvents, loadDropin } from './dropin-realm.mjs';

// A real ACCS sandbox cart response, so the fake backend returns what transformCart expects.
const fixture = JSON.parse(readFileSync(new URL('./fixtures/sandbox-cart.json', import.meta.url), 'utf8'));
export const SKUS = Object.keys(fixture.items);

// Loads the cart drop-in into a fresh realm with its event listeners mounted, as on a page,
// and publishes the backend's current cart like the initial page load does.
export async function loadCart({ fetch, mutate }) {
  const { api, load } = loadDropin('storefront-cart/api.js', { fetch, mutate });
  const { events } = load('tools/event-bus.js');
  api.setEndpoint('https://commerce.test/graphql');
  api.config.setConfig({ disableGuestCart: false });
  api.initialize.listeners();
  api.s.cartId = 'cart-1';
  await api.refreshCart();
  await deliverEvents();
  return {
    addProductsToCart: api.addProductsToCart,
    updateProductsFromCart: api.updateProductsFromCart,
    // What cart containers render.
    publishedCart: () => events.lastPayload('cart/data') ?? null,
    // What the next updateProductsFromCart call builds its request from.
    persistedCart: () => api.getCartDataFromCache(),
  };
}

const money = (value) => ({ currency: 'USD', value });
const total = (lines) => lines.reduce((sum, { quantity }) => sum + quantity, 0);

// An in-memory Commerce cart that follows sandbox behavior:
// - addProductsToCart saves each valid item and reports the others in `user_errors`;
// - updateCartItems saves nothing if any item fails, yet its response cart shows the
//   requested quantities applied up to and including the item over the cart limit;
// - the cart holds at most `maxQuantity` items in total.
// Responses can be held and delivered in any order, as the network may reorder them.
export function createCartBackend({ maxQuantity = 5, holdResponses = false } = {}) {
  let nextUid = 1;
  const backend = {
    lines: [],
    faults: [],
    requests: [],
    held: [],
  };

  const cartJson = (lines) => {
    const items = lines.map(({ uid, sku, quantity }) => {
      const template = structuredClone(fixture.items[sku]);
      const price = template.prices.price.value;
      Object.assign(template.prices, {
        row_total: money(price * quantity),
        row_total_including_tax: money(price * quantity),
      });
      return { ...template, uid, quantity };
    });
    const subtotal = items.reduce((sum, item) => sum + item.prices.row_total.value, 0);
    const cart = structuredClone(fixture.cart);
    cart.itemsV2.items = items;
    cart.itemsV2.total_count = items.length;
    cart.total_quantity = lines.reduce((sum, { quantity }) => sum + quantity, 0);
    ['subtotal_with_discount_excluding_tax', 'subtotal_including_tax', 'subtotal_excluding_tax',
      'grand_total', 'grand_total_excluding_tax']
      .filter((key) => cart.prices[key]).forEach((key) => { cart.prices[key] = money(subtotal); });
    return cart;
  };

  const tooMany = { code: 'UNDEFINED', message: 'You have reached the maximum amount of items.' };

  const resolvers = {
    GUEST_CART_QUERY: () => ({ data: { cart: cartJson(backend.lines) } }),
    ADD_PRODUCTS_TO_CART_MUTATION: ({ cartItems }) => {
      const userErrors = [];
      cartItems.forEach(({ sku, quantity }) => {
        if (!fixture.items[sku]) {
          userErrors.push({ code: 'PRODUCT_NOT_FOUND', message: `Could not find a product with SKU "${sku}"` });
          return;
        }
        if (total(backend.lines) + quantity > maxQuantity) {
          userErrors.push(tooMany);
          return;
        }
        const line = backend.lines.find((candidate) => candidate.sku === sku);
        if (line) line.quantity += quantity;
        else backend.lines.push({ uid: `uid-${nextUid++}`, sku, quantity }); // eslint-disable-line no-plusplus
      });
      return {
        data: { addProductsToCart: { cart: cartJson(backend.lines), user_errors: userErrors } },
        committed: userErrors.length < cartItems.length,
        errors: userErrors,
      };
    },
    UPDATE_PRODUCTS_FROM_CART_MUTATION: ({ cartItems }) => {
      const requested = structuredClone(backend.lines);
      let error = null;
      cartItems.every(({ cart_item_uid: uid, quantity }) => {
        const index = requested.findIndex((line) => line.uid === uid);
        if (index < 0) error = { code: 'COULD_NOT_FIND_CART_ITEM', message: `Could not find cart item with id: ${uid}.` };
        else if (quantity === 0) requested.splice(index, 1);
        else {
          const others = total(requested) - requested[index].quantity;
          if (others + quantity > maxQuantity) error = tooMany;
          requested[index].quantity = quantity;
        }
        return !error;
      });
      if (!error) backend.lines = requested;
      return {
        data: { updateCartItems: { cart: cartJson(requested), errors: error ? [error] : [] } },
        committed: !error,
        errors: error ? [error] : [],
      };
    },
  };

  backend.fetch = (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    const operation = query.match(/(?:mutation|query)\s+(\w+)/)?.[1];
    const resolver = resolvers[operation];
    if (!resolver) return Promise.reject(new Error(`Unexpected GraphQL operation: ${operation}`));
    const fault = operation === 'GUEST_CART_QUERY' ? 'none' : (backend.faults.shift() ?? 'none');
    const request = {
      operation, variables, fault, committed: false, errors: [],
    };
    if (operation !== 'GUEST_CART_QUERY') backend.requests.push(request);
    if (fault === 'network-before-commit') return Promise.reject(new TypeError('Failed to fetch'));
    const { data, committed = false, errors = [] } = resolver(variables);
    Object.assign(request, { committed, errors });
    const response = () => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
    if (!holdResponses || operation === 'GUEST_CART_QUERY') return Promise.resolve(response());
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
