import { deliverEvents, loadDropin } from './dropin-realm.mjs';

// Loads the cart and checkout drop-ins into one realm, so they share the event bus as on the
// checkout page. `transport` is a sandbox fetch or a cart model backend; `mutate` may seed a
// fault into a drop-in's source. With `signedIn`, the page loads as for a signed-in shopper:
// the cart cookie holds the customer cart and the auth drop-in announces the sign-in, so both
// drop-ins read the customer cart.
export async function loadCartAndCheckout(transport, { mutate, signedIn = false } = {}) {
  const page = { sent: 0 };
  const fetch = (...args) => {
    page.sent += 1;
    return transport.fetch(...args);
  };
  const { api: cart, load } = loadDropin('storefront-cart/api.js', { fetch, mutate });
  const checkout = load('storefront-checkout/api.js');
  const { events } = load('tools/event-bus.js');
  [cart, checkout].forEach((api) => api.setEndpoint('https://commerce.test/graphql'));
  cart.config.setConfig({ disableGuestCart: false });
  cart.initialize.listeners();
  await checkout.initialize.init({});
  checkout.initialize.listeners(checkout.config.getConfig());
  cart.s.cartId = transport.cartId;
  if (signedIn) events.emit('authenticated', true);
  else events.emit('cart/initialized', await cart.refreshCart());
  return Object.assign(page, {
    addProductsToCart: cart.addProductsToCart,
    updateProductsFromCart: cart.updateProductsFromCart,
    applyCouponsToCart: cart.applyCouponsToCart,
    // `{ address }` or `{ customerAddressId }`.
    setShippingAddress: checkout.setShippingAddress,
    setShippingMethods: checkout.setShippingMethods,
    // `{ address }`, `{ customerAddressId }` or `{ sameAsShipping: true }`.
    setBillingAddress: checkout.setBillingAddress,
    setGuestEmailOnCart: checkout.setGuestEmailOnCart,
    isEmailAvailable: checkout.isEmailAvailable,
    // The checkout login form's email check: it sends only emails that pass.
    formAcceptsEmail: checkout.f,
    // The checkout form's "bill to shipping address" checkbox (on by default).
    setBillToShipping: (value) => checkout.n({ isBillToShipping: value }),
    publishedCart: () => events.lastPayload('cart/data') ?? null,
    // The cart the checkout page renders: addresses and shipping rates.
    checkoutCart: () => checkout.a() ?? null,
  });
}

// The sandbox needs time for real responses; an in-memory backend sets `tickMs` to 0.
export const tick = (ms = 10) => new Promise((done) => { setTimeout(done, ms); });

// Listener chains (cart/updated → checkout getCart → checkout/updated → cart refresh) send
// requests after earlier ones finish, so keep releasing responses until the page is quiet.
export async function settle(state) {
  const { transport, page } = state;
  for (let quiet = 0; quiet < 3;) {
    const before = page.sent;
    // A pending call may send its next request only after an earlier response, so deliver
    // responses rather than waiting on the calls themselves.
    await transport.settle?.(); // eslint-disable-line no-await-in-loop
    while (transport.held.length > 0) transport.deliver(0);
    await deliverEvents(); // eslint-disable-line no-await-in-loop
    await tick(transport.tickMs); // eslint-disable-line no-await-in-loop
    const done = state.pending.every((call) => call.done);
    quiet = done && page.sent === before && transport.held.length === 0 ? quiet + 1 : 0;
  }
  state.pending = [];
}
