// Signs a guest in on the ACCS sandbox, with and without a cart change in flight:
//   HEGEL_SANDBOX=1 node --test test/hegel/sign-in-sandbox.test.mjs
// Each test creates a throwaway customer (an example.com address) and deletes it afterwards.
// No orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { cartFromModel, loadCart } from './cart-harness.mjs';
import { deliverEvents, loadDropin } from './dropin-realm.mjs';
import {
  cartFromSandbox, createCustomer, createGuestCart, gql, sandboxEnabled, sandboxFetch,
} from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';

const tick = () => new Promise((done) => { setTimeout(done, 10); });

async function settle(transport) {
  for (let quiet = 0; quiet < 3;) {
    const before = transport.requests.length;
    await Promise.allSettled(transport.inFlight); // eslint-disable-line no-await-in-loop
    await deliverEvents(); // eslint-disable-line no-await-in-loop
    await new Promise((done) => { setTimeout(done, 20); }); // eslint-disable-line no-await-in-loop
    quiet = transport.requests.length === before ? quiet + 1 : 0;
  }
}

async function signInWithGuestItems({ addDuringSignIn }) {
  const customer = await createCustomer();
  try {
    const transport = sandboxFetch();
    const guestCartId = await createGuestCart();
    const cart = await loadCart({ fetch: transport.fetch, cartId: guestCartId });
    await cart.addProductsToCart([{ sku: 'ADB174', quantity: 1 }]);
    // As the storefront does: set the token, then announce the sign-in.
    transport.token = customer.token;
    cart.signIn();
    const added = addDuringSignIn
      ? cart.addProductsToCart([{ sku: 'ADB150', quantity: 1 }]).catch(() => 'rejected')
      : null;
    await settle(transport);
    // The shopper keeps shopping after signing in.
    const later = await cart.addProductsToCart([{ sku: 'ADB150', quantity: 1 }])
      .then((result) => (result === null ? 'resolves null' : 'ok'), (error) => String(error));
    await settle(transport);
    const stored = await customer.cart();
    const guest = await gql('query ($id: String!) { cart(cart_id: $id) { id } }', { id: guestCartId });
    return {
      added: await added, stored, guest, cart, transport, later,
    };
  } finally {
    await customer.remove();
  }
}

test('sandbox: signing in merges the guest cart into the customer cart', { skip }, async () => {
  const {
    stored, guest, cart, later,
  } = await signInWithGuestItems({ addDuringSignIn: false });
  assert.equal(later, 'ok', 'a later add succeeds');
  assert.deepEqual(cartFromSandbox(stored).lines, { ADB174: 1, ADB150: 1 }, 'the customer cart has the guest items and the later add');
  assert.ok(guest.errors, 'the guest cart is no longer usable');
  assert.deepEqual(cartFromModel(cart.publishedCart()), cartFromSandbox(stored), 'the cart shows the customer cart');
});

test('sandbox: adding a product right after signing in keeps the guest items', { skip, todo: 'known drop-in gap: sign-in race' }, async () => {
  const {
    added, stored, guest, cart, transport, later,
  } = await signInWithGuestItems({ addDuringSignIn: true });
  const problems = [];
  if (added === null) problems.push('the add during sign-in resolves null instead of succeeding or rejecting');
  if (cartFromSandbox(stored).lines.ADB174 !== 1) problems.push('the customer cart lacks the guest items');
  if (!guest.errors) problems.push('the guest cart was not merged and still holds the items');
  if (!isDeepStrictEqual(cartFromModel(cart.publishedCart()), cartFromSandbox(stored))) {
    problems.push(`the cart shows ${JSON.stringify(cartFromModel(cart.publishedCart()).lines)}, not the customer cart`);
  }
  if (later !== 'ok') problems.push(`a later add fails: ${later}`);
  const trace = transport.requests.map(({ operation, errors }) => `${operation}${errors.length ? ` (${errors[0].message})` : ''}`);
  assert.deepEqual(problems, [], `requests: ${trace.join(', ')}`);
});

// The page-load initializeCart is still reading the guest cart when the shopper signs in, so
// the sign-in handler's initializeCart returns early.
test('sandbox: signing in while the cart initializes loads the customer cart', { skip, todo: 'known drop-in gap: sign-in during initialization' }, async () => {
  const customer = await createCustomer();
  try {
    const transport = sandboxFetch({ holdResponses: true, hold: (operation) => operation === 'GUEST_CART_QUERY' });
    const guestCartId = await createGuestCart();
    await gql(`mutation ($id: String!) {
      addProductsToCart(cartId: $id, cartItems: [{ sku: "ADB174", quantity: 1 }]) { cart { id } }
    }`, { id: guestCartId });
    const { api, load } = loadDropin('storefront-cart/api.js', { fetch: transport.fetch });
    const { events } = load('tools/event-bus.js');
    api.setEndpoint('https://commerce.test/graphql');
    api.config.setConfig({ disableGuestCart: false });
    api.initialize.listeners();
    api.s.cartId = guestCartId;
    const initialized = api.initializeCart();
    while (transport.held.length === 0) await tick(); // eslint-disable-line no-await-in-loop
    transport.token = customer.token;
    events.emit('authenticated', true);
    await deliverEvents();
    transport.hold = () => false;
    await transport.settle();
    await initialized;
    await settle(transport);
    const later = await api.addProductsToCart([{ sku: 'ADB150', quantity: 1 }])
      .then((result) => (result === null ? 'resolves null' : 'ok'), (error) => String(error));
    await settle(transport);
    const stored = await customer.cart();
    const problems = [];
    if (cartFromSandbox(stored).lines.ADB174 !== 1) problems.push('the customer cart lacks the guest items');
    if (later !== 'ok') problems.push(`a later add fails: ${later}`);
    const published = cartFromModel(events.lastPayload('cart/data'));
    if (!isDeepStrictEqual(published, cartFromSandbox(stored))) {
      problems.push(`the cart shows ${JSON.stringify(published.lines)}, not the customer cart ${JSON.stringify(cartFromSandbox(stored).lines)}`);
    }
    const trace = transport.requests.map(({ operation, errors }) => `${operation}${errors.length ? ` (${errors[0].message})` : ''}`);
    assert.deepEqual(problems, [], `requests: ${trace.join(', ')}`);
  } finally {
    await customer.remove();
  }
});
