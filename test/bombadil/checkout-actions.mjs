import { registerCustomAction } from '@antithesishq/bombadil/browser';
import { checkoutMode, testGuest, testSavedAddresses } from './checkout-policy.mjs';
import { serverAddressBook } from './checkout-fuzz-policy.mjs';
import { assertCouponSandboxEndpoint } from './checkout-coupon-policy.mjs';

// Checkout setup actions shared by the checkout specifications. This module exports no
// properties, so specifications can import it without adding checks.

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
    window.sessionStorage.setItem('bombadil-customer-email', email);
    if (['signout', 'signin'].includes(checkoutMode(window).customer)) {
      window.sessionStorage.setItem('bombadil-customer-password', password);
    }
    await getCustomerToken({ email, password, translations: { customerTokenErrorMessage: 'Sign-in failed' } });
    if (!signedIn()) throw new Error('Customer sign-in failed.');
  }
  const readBook = async () => {
    const data = await call(`{ customer { addresses { id firstname lastname street city postcode
      country_code telephone region { region_code } } } }`);
    return {
      book: serverAddressBook({ data }),
      streets: data?.customer?.addresses?.flatMap((address) => address.street || []) || [],
    };
  };
  const existing = await readBook();
  if (!existing.book) throw new Error('Customer address book is unavailable.');
  const inputs = testSavedAddresses.slice(existing.book.length, target);
  for (let index = 0; index < inputs.length; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    await call(`mutation ($input: CustomerAddressInput!) {
      createCustomerAddress(input: $input) { id } }`, { input: inputs[index] });
  }
  const { book, streets } = await readBook();
  if (!book || book.length !== target) throw new Error('Customer address book setup failed.');
  window.sessionStorage.setItem('bombadil-address-book', JSON.stringify(book));
  window.sessionStorage.setItem('bombadil-saved-address-streets', JSON.stringify(streets));
  window.sessionStorage.setItem('bombadil-customer-ready', String(target));
}

export const seedCustomer = registerCustomAction('seedTestCustomer', async (_document, window, addressCount) => {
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

export const seed = registerCustomAction('seedCheckoutGuestOnce', async (_document, window) => {
  if (window.location.pathname !== '/cart') throw new Error('Checkout setup requires /cart.');
  if (window.sessionStorage.getItem('bombadil-checkout-seeded') === 'true') return;
  const mode = checkoutMode(window);
  window.sessionStorage.setItem('bombadil-mode', JSON.stringify(mode));
  if (mode.couponCode) {
    if (window.sessionStorage.getItem('bombadil-coupon-seeding')) return;
    window.sessionStorage.setItem('bombadil-coupon-seeding', 'true');
    const { getConfigValue } = await import(
      `${window.location.origin}/scripts/__dropins__/tools/lib/aem/configs.js`
    );
    const config = await (await window.fetch('/config.json', { cache: 'no-store' })).json();
    const expected = config.public?.default?.['commerce-endpoint'];
    const runtime = getConfigValue('commerce-core-endpoint') || getConfigValue('commerce-endpoint');
    assertCouponSandboxEndpoint(expected, runtime);
    window.sessionStorage.setItem('bombadil-coupon-endpoint', runtime);
  }
  window.sessionStorage.setItem('bombadil-checkout-seeded', 'true');
  const moduleUrl = new URL('/scripts/__dropins__/storefront-cart/api.js', window.location.origin).href;
  const { addProductsToCart } = await import(moduleUrl);
  const cached = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
  if (!cached?.totalQuantity) {
    const quantity = mode.paymentTransitions || mode.couponCode ? 3 : 1;
    await addProductsToCart([{ sku: mode.sku, quantity }]);
  }
});

export const enter = registerCustomAction('enterGuestCheckout', async (_document, window) => {
  if (window.location.pathname !== '/cart') return;
  window.location.assign('/checkout');
});

export const pause = registerCustomAction('waitForCheckout', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 500); });
});
