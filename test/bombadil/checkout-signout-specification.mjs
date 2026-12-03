import { always, eventually, now } from '@antithesishq/bombadil';
import {
  actions, extract, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { checkoutState } from './checkout-state.mjs';
import { checkoutMode, customerDataLeaks, privateAddress } from './checkout-policy.mjs';
import { enter, pause, seedCustomer } from './checkout-actions.mjs';
import { cartQuantities, compareMergedCart, signOutCartFields } from './signout-cart-policy.mjs';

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
const cartReportKey = 'bombadil-signout-cart';
const readCartReport = (storage) => JSON.parse(storage.getItem(cartReportKey) || '{}');
const writeCartReport = (storage, update) => {
  storage.setItem(cartReportKey, JSON.stringify({ ...readCartReport(storage), ...update }));
};

async function freshCart(window, customer) {
  const module = customer ? 'storefront-auth' : 'storefront-cart';
  const { fetchGraphQl } = await import(`${window.location.origin}/scripts/__dropins__/${module}/api.js`);
  const id = window.document.cookie.match(/(?:^|;\s*)DROPIN__CART__CART-ID=([^;]+)/)?.[1];
  if (!customer && !id) throw new Error('Guest cart ID unavailable.');
  const query = customer
    ? `{ customerCart { ${signOutCartFields} } }`
    : `query SignOutGuestCart($id: String!) { cart(cart_id: $id) { ${signOutCartFields} } }`;
  const result = await fetchGraphQl(query, {
    method: 'POST', cache: 'no-store', ...(customer ? {} : { variables: { id: decodeURIComponent(id) } }),
  });
  if (result.errors?.length) throw new Error('Fresh cart read failed.');
  return cartQuantities(customer ? result.data?.customerCart : result.data?.cart);
}

// Reads run under a lock because Bombadil can abandon an action before its promise settles.
const captureCustomerCart = registerCustomAction('captureCustomerCartBeforeSignOut', async (_document, window) => {
  const storage = window.sessionStorage;
  const report = readCartReport(storage);
  if (report.pending || report.customer || report.error) return;
  writeCartReport(storage, { pending: 'customer' });
  freshCart(window, true).then((customer) => {
    if (!Object.keys(customer).length) throw new Error('Customer cart was empty before sign-out.');
    writeCartReport(storage, { customer, pending: null });
  }).catch((error) => writeCartReport(storage, {
    pending: null, error: String(error.message || error),
  }));
});

const signBackIn = registerCustomAction('signBackInAfterGuestCheckout', async (_document, window) => {
  const storage = window.sessionStorage;
  const report = readCartReport(storage);
  if (report.pending || report.signingIn || report.error || !report.customer) return;
  writeCartReport(storage, { pending: 'guest' });
  const start = async () => {
    const guest = await freshCart(window, false);
    if (!Object.keys(guest).length) throw new Error('Guest cart was empty before sign-in.');
    const email = storage.getItem('bombadil-customer-email');
    const password = storage.getItem('bombadil-customer-password');
    if (!email || !password) throw new Error('Test customer credentials unavailable.');
    const { getCustomerToken } = await import(
      `${window.location.origin}/scripts/__dropins__/storefront-auth/api.js`
    );
    writeCartReport(storage, {
      // The action runs only after the snapshot is initialized.
      // eslint-disable-next-line no-use-before-define
      guest, pending: null, signingIn: true, privacyLeaks: signOutReport.current.leaks,
    });
    storage.removeItem('bombadil-customer-password');
    await getCustomerToken({ email, password, translations: { customerTokenErrorMessage: 'Sign-in failed' } });
  };
  start().catch((error) => writeCartReport(storage, {
    pending: null, error: String(error.message || error),
  }));
});

const checkMergedCart = registerCustomAction('checkCartAfterSignIn', async (_document, window) => {
  const storage = window.sessionStorage;
  const report = readCartReport(storage);
  if (report.pending || report.checked || report.error || !report.signingIn) return;
  writeCartReport(storage, { pending: 'merged' });
  const check = async () => {
    let actual;
    let differences;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // eslint-disable-next-line no-await-in-loop
      actual = await freshCart(window, true);
      differences = compareMergedCart(report.customer, report.guest, actual);
      if (!differences.length) break;
      // eslint-disable-next-line no-await-in-loop
      await wait(window, 500);
    }
    writeCartReport(storage, {
      actual, differences, checked: true, pending: null,
    });
  };
  check().catch((error) => writeCartReport(storage, {
    pending: null, error: String(error.message || error),
  }));
});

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
  if (window.location.pathname !== '/checkout' || !link
    || storage.getItem('bombadil-signout-requested')) return;
  const wishlist = storage.getItem('DROPIN__WISHLIST__WISHLIST__DATA') || '';
  const values = [
    storage.getItem('bombadil-customer-email'),
    ...JSON.parse(storage.getItem('bombadil-saved-address-streets') || '[]'),
    ...(storage.getItem('bombadil-private-typed')
      ? [privateAddress.firstname, privateAddress.lastname, privateAddress.street,
        privateAddress.city, privateAddress.telephone] : []),
    wishlist.match(/"sharing_?code"\s*:\s*"([^"]+)"/i)?.[1],
  ].filter(Boolean);
  storage.setItem('bombadil-private-values', JSON.stringify([...new Set(values)]));
  storage.setItem('bombadil-signout-requested', String(Date.now()));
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
  const requested = Boolean(storage.getItem('bombadil-signout-requested'));
  const cart = readCartReport(storage);
  const signOutLink = [...document.querySelectorAll('.checkout-login-form__link')]
    .some((element) => /sign out/i.test(element.textContent));
  const guestEmailField = Boolean(document.getElementById('customer-email'));
  if (requested && !storage.getItem('bombadil-signed-out')
    && !document.cookie.includes('auth_dropin_user_token=') && !signOutLink
    && (window.location.pathname === '/cart' || guestEmailField)) {
    storage.setItem('bombadil-signed-out', String(Date.now()));
  }
  const signedOut = Boolean(storage.getItem('bombadil-signed-out'));
  const values = JSON.parse(storage.getItem('bombadil-private-values') || '[]');
  const places = {};
  if (signedOut && !cart.signingIn) {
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
    requested,
    signedOut,
    privateTyped: Boolean(storage.getItem('bombadil-private-typed')),
    values: values.length,
    guestCheckout: Boolean(storage.getItem('bombadil-guest-checkout')),
    leaks: cart.signingIn ? cart.privacyLeaks || [] : customerDataLeaks(values, places),
    cart,
    signOutLink,
    guestEmailField,
  };
});

export const signOutExploration = weighted([
  [10, actions(() => {
    const state = checkoutState.current;
    const report = signOutReport.current;
    const { cart } = report;
    if (!report.requested) {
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
        if (!cart.customer) return cart.pending || cart.error ? [] : [captureCustomerCart()];
        return report.privateTyped ? [signOut()] : [typePrivate(), typePrivate(), signOut()];
      }
      return [];
    }
    if (!report.signedOut) return [];
    if (cart.signingIn) {
      return state.signedIn && !cart.checked && !cart.pending && !cart.error
        ? [checkMergedCart()] : [];
    }
    if (state.path === '/checkout' && !state.signedIn && report.guestCheckout
      && report.guestEmailField && !report.signOutLink && !cart.pending && !cart.error) {
      return [signBackIn()];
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

export const signOutEndsSession = always(now(() => signOutReport.current.requested)
  .implies(eventually(() => !checkoutState.current.signedIn
    || Boolean(signOutReport.current.cart.signingIn)).within(10, 'seconds')));

// A checkout reached after sign-out is a guest checkout: an email field and no Sign Out link.
export const signedOutCheckoutIsGuest = always(now(() => signOutReport.current.requested
  && !signOutReport.current.cart.signingIn && checkoutState.current.path === '/checkout')
  .implies(eventually(() => checkoutState.current.path !== '/checkout'
    || Boolean(signOutReport.current.cart.signingIn)
    || (signOutReport.current.guestEmailField && !signOutReport.current.signOutLink))
    .within(20, 'seconds')));

export const signOutPreservesCustomerCart = always(() => (
  !signOutReport.current.cart.checked || signOutReport.current.cart.differences.length === 0
));
