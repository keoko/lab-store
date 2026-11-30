import { always, eventually, now } from '@antithesishq/bombadil';
import { actions, registerCustomAction, weighted } from '@antithesishq/bombadil/browser';
import { checkoutState } from './checkout-state.mjs';
import { testGuest } from './checkout-policy.mjs';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
} from './specification.mjs';

const seed = registerCustomAction('seedCheckoutGuestOnce', async (_document, window) => {
  if (window.location.pathname !== '/cart') throw new Error('Checkout setup requires /cart.');
  if (window.sessionStorage.getItem('bombadil-checkout-seeded') === 'true') return;
  window.sessionStorage.setItem('bombadil-checkout-seeded', 'true');
  const moduleUrl = new URL('/scripts/__dropins__/storefront-cart/api.js', window.location.origin).href;
  const { addProductsToCart } = await import(moduleUrl);
  const cached = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
  if (!cached?.totalQuantity) await addProductsToCart([{ sku: 'ADB150', quantity: 1 }]);
});

const enter = registerCustomAction('enterGuestCheckout', async (_document, window) => {
  if (window.location.pathname !== '/cart') return;
  window.location.assign('/checkout');
});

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
  const values = {
    'customer-email': testGuest.email,
    shipping_firstname: testGuest.firstName,
    shipping_lastname: testGuest.lastName,
    shipping_street: variant === 1 ? '101 Test Street' : '100 Test Street',
    shipping_city: testGuest.city,
    shipping_postcode: testGuest.postCode,
    shipping_telephone: testGuest.telephone,
  };
  const country = document.querySelector('#shipping_country_code');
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
  const region = document.querySelector('#shipping_region');
  const texas = region && [...region.options].find((option) => option.textContent === 'Texas');
  if (!texas) throw new Error('Texas shipping region is unavailable.');
  region.value = texas.value;
  region.dispatchEvent(new window.Event('change', { bubbles: true }));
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

const pause = registerCustomAction('waitForCheckout', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 500); });
});

export const checkoutExploration = weighted([
  [10, actions(() => {
    const state = checkoutState.current;
    if (state.attempted || state.orderNumber) return [];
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
