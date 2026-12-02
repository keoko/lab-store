import { always, eventually, now } from '@antithesishq/bombadil';
import { actions, registerCustomAction, weighted } from '@antithesishq/bombadil/browser';
import { checkoutState } from './checkout-state.mjs';
import { testGuest } from './checkout-policy.mjs';
import {
  enter, pause, seed, seedCustomer,
} from './checkout-actions.mjs';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
} from './specification.mjs';

const prepare = registerCustomAction('fillSyntheticCheckout', async (document, window, variant) => {
  if (window.location.pathname !== '/checkout'
    || window.sessionStorage.getItem('bombadil-order-attempted')) return;
  const eventUrl = new URL('/scripts/__dropins__/tools/event-bus.js', window.location.origin).href;
  const { events } = await import(eventUrl);
  if (!window.bombadilOrderObserver) {
    window.bombadilOrderObserver = true;
    events.on('order/placed', (order) => {
      window.sessionStorage.setItem('bombadil-order-number', String(order.number || ''));
      const count = Number(window.sessionStorage.getItem('bombadil-order-count') || 0);
      window.sessionStorage.setItem('bombadil-order-count', String(count + 1));
    });
  }
  const signedIn = document.cookie.includes('auth_dropin_user_token=');
  // Guests wait for the email field; signed-in customers have none.
  if (!signedIn && !document.getElementById('customer-email')) return;
  // Virtual carts have no shipping form; a selected saved address needs no form.
  const visible = (element) => element && element.getBoundingClientRect().height > 0;
  const prefix = ['shipping', 'billing'].find((kind) => visible(document.getElementById(`${kind}_firstname`)));
  if (!prefix && !document.querySelector('input[name="selectedShippingAddress"]:checked, input[name="selectedBillingAddress"]:checked')) {
    throw new Error('Missing checkout address form.');
  }
  const values = {
    ...(signedIn ? {} : { 'customer-email': testGuest.email }),
    ...(prefix ? {
      [`${prefix}_firstname`]: testGuest.firstName,
      [`${prefix}_lastname`]: testGuest.lastName,
      [`${prefix}_street`]: variant === 1 ? '101 Test Street' : '100 Test Street',
      [`${prefix}_city`]: testGuest.city,
      [`${prefix}_postcode`]: testGuest.postCode,
      [`${prefix}_telephone`]: testGuest.telephone,
    } : {}),
  };
  const country = prefix && document.querySelector(`#${prefix}_country_code`);
  if (country && country.value !== 'US') {
    country.value = 'US';
    country.dispatchEvent(new window.Event('change', { bubbles: true }));
    await new Promise((resolve) => { window.setTimeout(resolve, 300); });
  }
  const entries = Object.entries(values);
  for (let index = 0; index < entries.length; index += 1) {
    const [id, value] = entries[index];
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing checkout input: ${id}`);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(element, value);
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
    element.dispatchEvent(new window.Event('change', { bubbles: true }));
    element.dispatchEvent(new window.Event('blur', { bubbles: true }));
    // Re-query after each input so address-form rerenders do not drop later edits.
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { window.setTimeout(resolve, 150); });
  }
  const region = prefix && document.querySelector(`#${prefix}_region`);
  const texas = region && [...region.options].find((option) => option.textContent === 'Texas');
  if (prefix && !texas) throw new Error('Texas region is unavailable.');
  if (texas) {
    region.value = texas.value;
    region.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  const sameAddress = document.querySelector('.checkout-bill-to-shipping-address__checkbox');
  if (sameAddress && !sameAddress.checked) sameAddress.click();
  const shipping = document.querySelector('input[name="shipping-method"][value="flatrate - flatrate"]');
  if (shipping && !shipping.checked) shipping.click();
  const payment = document.querySelector('input[name="payment-method"][value="checkmo"]');
  if (!payment) throw new Error('Offline check/money-order payment is unavailable; no order will be placed.');
  if (!payment.checked) payment.click();
  document.querySelectorAll('.checkout__terms-and-conditions input[type="checkbox"]')
    .forEach((term) => { if (!term.checked) term.click(); });
  if (!window.sessionStorage.getItem('bombadil-checkout-prepared')) {
    window.sessionStorage.setItem('bombadil-checkout-prepared', String(Date.now()));
  }
});

export const checkoutExploration = weighted([
  [10, actions(() => {
    const state = checkoutState.current;
    if (state.attempted || state.orderNumber) return [];
    if (state.customerMode === 'new' && !state.customerReady) {
      if (state.path !== '/cart' || !state.cartReady || state.customerSeeding
        || state.customerAttempts >= 3) return [];
      // A retry keeps the address count recorded by the first attempt.
      if (state.customerCreated) return [seedCustomer(0)];
      return [0, 1, 2].map((count) => seedCustomer(count));
    }
    // A signed-in add-to-cart before the customer cart id is known creates a guest cart.
    if (state.signedIn && !state.cartId) return [];
    if (state.path === '/cart' && state.cartReady && !state.seeded) return [seed()];
    if (state.path === '/cart' && state.seeded && state.quantity > 0) return [enter()];
    if (state.path === '/checkout' && state.checkoutReady && !state.prepared) return [prepare(0)];
    return [];
  })],
  [1, actions(() => (checkoutState.current.path === '/checkout'
    && checkoutState.current.prepared && !checkoutState.current.attempted
    ? [prepare(0), prepare(1)] : []))],
  [8, actions(() => [pause()])],
]);

export const staysInCheckoutFlow = always(() => (
  ['/cart', '/checkout', '/order-details'].includes(checkoutState.current.path)
));

export const checkoutBecomesUsable = always(() => {
  const { path } = checkoutState.current;
  return eventually(() => checkoutState.current.path !== path
    || (path === '/cart' && checkoutState.current.cartReady)
    || (path === '/checkout' && checkoutState.current.checkoutReady)
    || (path === '/order-details' && checkoutState.current.confirmation)).within(20, 'seconds');
});

export const atMostOneTestOrder = always(() => checkoutState.current.orderCount <= 1);

export const orderAttemptCompletes = always(
  now(() => checkoutState.current.attempted).implies(
    eventually(() => checkoutState.current.confirmation
      || checkoutState.current.error).within(30, 'seconds'),
  ),
);
