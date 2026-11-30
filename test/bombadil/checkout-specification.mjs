import { always, eventually, now } from '@antithesishq/bombadil';
import { actions, registerCustomAction, weighted } from '@antithesishq/bombadil/browser';
import { checkoutState } from './checkout-state.mjs';
import { checkoutMode, testGuest, testSavedAddresses } from './checkout-policy.mjs';
import { serverAddressBook } from './checkout-fuzz-policy.mjs';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
} from './specification.mjs';

// Creates a throwaway customer with `addressCount` saved addresses, signs in, records the
// address book as the run's baseline and reloads so the cart drop-in loads the customer cart.
// The password is random and never leaves the browser. Bombadil may abandon a slow custom
// action while its promise keeps running, so the setup runs once in the page under a
// sessionStorage lock and the action returns at once. A failed setup clears the lock; the
// retry keeps a signed-in account and address count and only adds the missing addresses.
async function setUpCustomer(window, target) {
  const moduleUrl = new URL('/scripts/__dropins__/storefront-auth/api.js', window.location.origin).href;
  const { fetchGraphQl, getCustomerToken } = await import(moduleUrl);
  const call = async (query, variables) => {
    const result = await fetchGraphQl(query, { method: 'POST', variables });
    if (result.errors?.length) throw new Error(`Customer setup failed: ${result.errors[0].message}`);
    return result.data;
  };
  const signedIn = () => window.document.cookie.includes('auth_dropin_user_token=');
  if (!signedIn()) {
    const email = `bombadil+${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.invalid`;
    const password = `Bmb-${window.crypto.randomUUID()}-1a`;
    await call(`mutation ($input: CustomerCreateInput!) {
      createCustomerV2(input: $input) { customer { email } } }`, {
      input: {
        firstname: testGuest.firstName, lastname: testGuest.lastName, email, password,
      },
    });
    await getCustomerToken({ email, password, translations: { customerTokenErrorMessage: 'Sign-in failed' } });
    if (!signedIn()) throw new Error('Customer sign-in failed.');
  }
  const readBook = async () => serverAddressBook({
    data: await call(`{ customer { addresses { id firstname lastname street city postcode
      country_code telephone region { region_code } } } }`),
  });
  const existing = await readBook();
  if (!existing) throw new Error('Customer address book is unavailable.');
  const inputs = testSavedAddresses.slice(existing.length, target);
  for (let index = 0; index < inputs.length; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await call(`mutation ($input: CustomerAddressInput!) {
      createCustomerAddress(input: $input) { id } }`, { input: inputs[index] });
  }
  const book = await readBook();
  if (!book || book.length !== target) throw new Error('Customer address book setup failed.');
  window.sessionStorage.setItem('bombadil-address-book', JSON.stringify(book));
  window.sessionStorage.setItem('bombadil-customer-ready', String(target));
}

const seedCustomer = registerCustomAction('seedTestCustomer', async (_document, window, addressCount) => {
  const storage = window.sessionStorage;
  if (window.location.pathname !== '/cart' || storage.getItem('bombadil-customer-ready')
    || storage.getItem('bombadil-customer-seeding')) return;
  storage.setItem('bombadil-mode', JSON.stringify(checkoutMode(window)));
  storage.setItem('bombadil-customer-created', 'true');
  const target = Number(storage.getItem('bombadil-customer-addresses') ?? addressCount);
  storage.setItem('bombadil-customer-addresses', String(target));
  storage.setItem('bombadil-customer-attempts', String(Number(storage.getItem('bombadil-customer-attempts') || 0) + 1));
  storage.setItem('bombadil-customer-seeding', String(Date.now()));
  setUpCustomer(window, target).then(() => {
    storage.removeItem('bombadil-customer-seeding');
    window.location.reload();
  }, (error) => {
    storage.setItem('bombadil-customer-error', String(error?.message || error));
    storage.removeItem('bombadil-customer-seeding');
  });
});

const seed = registerCustomAction('seedCheckoutGuestOnce', async (_document, window) => {
  if (window.location.pathname !== '/cart') throw new Error('Checkout setup requires /cart.');
  if (window.sessionStorage.getItem('bombadil-checkout-seeded') === 'true') return;
  const mode = checkoutMode(window);
  window.sessionStorage.setItem('bombadil-mode', JSON.stringify(mode));
  window.sessionStorage.setItem('bombadil-checkout-seeded', 'true');
  const moduleUrl = new URL('/scripts/__dropins__/storefront-cart/api.js', window.location.origin).href;
  const { addProductsToCart } = await import(moduleUrl);
  const cached = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
  if (!cached?.totalQuantity) await addProductsToCart([{ sku: mode.sku, quantity: 1 }]);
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

const pause = registerCustomAction('waitForCheckout', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 500); });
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
