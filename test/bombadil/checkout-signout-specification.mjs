import { always, eventually, now } from '@antithesishq/bombadil';
import {
  actions, extract, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { checkoutState } from './checkout-state.mjs';
import { checkoutMode, customerDataLeaks, privateAddress } from './checkout-policy.mjs';
import { enter, pause, seedCustomer } from './checkout-actions.mjs';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
  staysInCheckoutFlow,
  checkoutBecomesUsable,
} from './checkout-specification.mjs';

const wait = (window, ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });

// Adds the product once per cart owner: first to the customer cart, then, after sign-out,
// to a new guest cart.
const seedCart = registerCustomAction('seedSignOutCart', async (_document, window) => {
  const storage = window.sessionStorage;
  const key = storage.getItem('bombadil-signed-out') ? 'bombadil-guest-seeded' : 'bombadil-checkout-seeded';
  if (window.location.pathname !== '/cart' || storage.getItem(key)) return;
  storage.setItem(key, 'true');
  const moduleUrl = new URL('/scripts/__dropins__/storefront-cart/api.js', window.location.origin).href;
  const { addProductsToCart } = await import(moduleUrl);
  await addProductsToCart([{ sku: checkoutMode(window).sku, quantity: 1 }]);
});

// Chooses "Use a different address" when saved addresses are offered and types the
// distinctive private address into the shipping form.
const typePrivate = registerCustomAction('typePrivateAddress', async (document, window) => {
  if (window.location.pathname !== '/checkout') return;
  const newAddress = document.getElementById('selectedShippingAddress_addressActions');
  // The radio is covered by its label, so it is clicked in the page.
  if (newAddress && !newAddress.checked) newAddress.click();
  const visible = () => document.getElementById('shipping_firstname')?.getBoundingClientRect().height > 0;
  for (let tries = 0; tries < 20 && !visible(); tries += 1) {
    // eslint-disable-next-line no-await-in-loop
    await wait(window, 150);
  }
  if (!visible()) return;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  const entries = Object.entries(privateAddress);
  for (let index = 0; index < entries.length; index += 1) {
    const [name, value] = entries[index];
    // Re-query after each input so address-form rerenders do not drop later edits.
    const element = document.getElementById(`shipping_${name}`);
    if (element) {
      setter.call(element, value);
      ['input', 'change', 'blur'].forEach((type) => element.dispatchEvent(new window.Event(type, { bubbles: true })));
    }
    // eslint-disable-next-line no-await-in-loop
    await wait(window, 150);
  }
  const region = document.getElementById('shipping_region');
  const texas = region && [...region.options].find((option) => option.textContent === 'Texas');
  if (texas) {
    region.value = texas.value;
    region.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  window.sessionStorage.setItem('bombadil-private-typed', String(Date.now()));
});

// Records every customer value the page has had (email, saved and typed addresses,
// wishlist sharing code) and clicks the checkout "Sign Out" link.
const signOut = registerCustomAction('signOutOfCheckout', async (document, window) => {
  const storage = window.sessionStorage;
  const link = [...document.querySelectorAll('.checkout-login-form__link')]
    .find((element) => /sign out/i.test(element.textContent));
  if (window.location.pathname !== '/checkout' || !link || storage.getItem('bombadil-signed-out')) return;
  const book = JSON.parse(storage.getItem('bombadil-address-book') || '[]');
  const wishlist = storage.getItem('DROPIN__WISHLIST__WISHLIST__DATA') || '';
  const values = [
    storage.getItem('bombadil-customer-email'),
    ...book.flatMap((address) => [].concat(address.street ?? [])),
    ...(storage.getItem('bombadil-private-typed')
      ? [privateAddress.firstname, privateAddress.lastname, privateAddress.street,
        privateAddress.city, privateAddress.telephone] : []),
    wishlist.match(/"sharing_?code"\s*:\s*"([^"]+)"/i)?.[1],
  ].filter(Boolean);
  storage.setItem('bombadil-private-values', JSON.stringify([...new Set(values)]));
  storage.setItem('bombadil-signed-out', String(Date.now()));
  link.click();
});

const enterAsGuest = registerCustomAction('enterCheckoutAsGuest', async (_document, window) => {
  if (window.location.pathname !== '/cart') return;
  window.sessionStorage.setItem('bombadil-guest-checkout', 'true');
  window.location.assign('/checkout');
});

// Named for run.mjs, which reads the last snapshot from the trace. After sign-out, every
// storage entry (except this test's own `bombadil-` keys), the cookies, every form field
// and the page text are searched for the recorded customer values.
const signOutReport = extract(({ document, window }) => {
  const storage = window.sessionStorage;
  const signedOut = Boolean(storage.getItem('bombadil-signed-out'));
  const values = JSON.parse(storage.getItem('bombadil-private-values') || '[]');
  const places = {};
  if (signedOut) {
    [['sessionStorage', window.sessionStorage], ['localStorage', window.localStorage]]
      .forEach(([name, store]) => {
        for (let index = 0; index < store.length; index += 1) {
          const key = store.key(index);
          if (!key.startsWith('bombadil-')) places[`${name}:${key}`] = store.getItem(key);
        }
      });
    places.cookies = document.cookie;
    document.querySelectorAll('input, select, textarea').forEach((field, index) => {
      if (field.value) places[`field:${field.id || field.name || index}`] = field.value;
    });
    places.page = document.body?.innerText || '';
  }
  return {
    signedOut,
    privateTyped: Boolean(storage.getItem('bombadil-private-typed')),
    values: values.length,
    guestCheckout: Boolean(storage.getItem('bombadil-guest-checkout')),
    leaks: signedOut ? customerDataLeaks(values, places) : [],
    signOutLink: [...document.querySelectorAll('.checkout-login-form__link')]
      .some((element) => /sign out/i.test(element.textContent)),
    guestEmailField: Boolean(document.getElementById('customer-email')),
  };
});

export const signOutExploration = weighted([
  [10, actions(() => {
    const state = checkoutState.current;
    const report = signOutReport.current;
    if (!report.signedOut) {
      if (!state.customerReady) {
        if (state.path !== '/cart' || !state.cartReady || state.customerSeeding
          || state.customerAttempts >= 3) return [];
        // One saved address, so checkout offers it next to "Use a different address".
        return [seedCustomer(1)];
      }
      // A signed-in add-to-cart before the customer cart id is known creates a guest cart.
      if (state.signedIn && !state.cartId) return [];
      if (state.path === '/cart' && state.cartReady && !state.seeded) return [seedCart()];
      if (state.path === '/cart' && state.seeded && state.quantity > 0) return [enter()];
      if (state.path === '/checkout' && state.checkoutReady && report.signOutLink) {
        return report.privateTyped ? [signOut()] : [typePrivate(), typePrivate(), signOut()];
      }
      return [];
    }
    if (state.signedIn || state.path !== '/cart' || !state.cartReady) return [];
    if (state.quantity === 0) return [seedCart()];
    return report.guestCheckout ? [] : [enterAsGuest()];
  })],
  [4, actions(() => [pause()])],
]);

// After sign-out, nothing the customer had or typed (email, saved or new address, wishlist
// sharing code) may remain in storage, cookies, form fields or the page.
export const signOutLeavesNoCustomerData = always(() => signOutReport.current.leaks.length === 0);

export const signOutEndsSession = always(now(() => signOutReport.current.signedOut)
  .implies(eventually(() => !checkoutState.current.signedIn).within(10, 'seconds')));

// A checkout reached after sign-out is a guest checkout: an email field and no Sign Out link.
export const signedOutCheckoutIsGuest = always(now(() => signOutReport.current.signedOut
  && checkoutState.current.path === '/checkout')
  .implies(eventually(() => checkoutState.current.path !== '/checkout'
    || (signOutReport.current.guestEmailField && !signOutReport.current.signOutLink))
    .within(20, 'seconds')));
