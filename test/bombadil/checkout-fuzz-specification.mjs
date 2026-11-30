import { always, eventually } from '@antithesishq/bombadil';
import {
  actions, extract, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { backendProbe, checkoutState } from './checkout-state.mjs';
import {
  cartAmountsAreValid, checkoutFieldIds, fieldValues, toggleSelectors,
} from './checkout-fuzz-policy.mjs';
import { testGuest } from './checkout-policy.mjs';
import { filterConsoleErrors } from './console-policy.mjs';

export {
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
  checkoutBecomesUsable,
} from './checkout-specification.mjs';

const backend = extract(({ window }) => {
  const probe = backendProbe(window);
  return {
    page: probe.page,
    now: Math.round(window.performance.now()),
    errors: probe.backendErrors.map((error) => ({ ...error, at: Math.round(error.at) })),
    addresses: probe.addresses,
    lastAddressErrorAt: probe.lastAddressErrorAt,
  };
});

// Drop-ins log backend errors as "FetchError: ..." after the response; those are judged by
// backendErrorsAreShown instead. Other console errors, or ones without a recent backend
// error on the same page, still fail.
const campaignConsole = extract((snapshot) => {
  const errors = filterConsoleErrors(snapshot.console);
  const probe = backendProbe(snapshot.window);
  const now = snapshot.window.performance.now();
  const recentBackendError = probe.backendErrors.some((error) => now - error.at < 10000);
  return {
    unexpected: errors.filter((entry) => !(recentBackendError
      && entry.message.startsWith('FetchError: '))),
  };
});

export const noConsoleErrors = always(() => campaignConsole.current.unexpected.length === 0);

const campaignState = extract(({ document, window }) => {
  const visible = (element) => element && !element.disabled
    && !element.closest('[hidden], [inert]')
    && element.getBoundingClientRect().height > 0;
  let cart = null;
  try {
    cart = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
  } catch {
    // The shared cache property reports malformed JSON.
  }
  return {
    path: window.location.pathname,
    fields: checkoutFieldIds.filter((id) => visible(document.getElementById(id))),
    toggles: toggleSelectors.filter((selector) => visible(document.querySelector(selector)?.closest('label')
      || document.querySelector(selector))),
    regions: ['shipping_region', 'billing_region'].flatMap((id) => {
      const element = document.getElementById(id);
      return visible(element) && element.options
        ? [...element.options].filter((option) => ['Texas', 'California', 'New York'].includes(option.textContent))
          .map((option) => ({ id, value: option.value }))
        : [];
    }),
    amountsValid: cartAmountsAreValid(cart),
    billToShipping: document.querySelector(toggleSelectors[0])?.checked ?? null,
    observedOrder: window.sessionStorage.getItem('bombadil-order-number') || '',
  };
});

function applyEdit(document, window, id, value) {
  if (window.location.pathname !== '/checkout' || !fieldValues(id).includes(value)) return false;
  const element = document.getElementById(id);
  if (!element || element.disabled || element.closest('[hidden], [inert]')) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  element.focus();
  setter.call(element, value);
  element.dispatchEvent(new window.Event('input', { bubbles: true }));
  element.dispatchEvent(new window.Event('change', { bubbles: true }));
  element.blur();
  return true;
}

const edit = registerCustomAction('fuzzCheckoutField', async (document, window, id, value) => {
  applyEdit(document, window, id, value);
});

// Leaves the value untouched long enough for the debounced save and its error UI to land.
const hold = registerCustomAction('fuzzCheckoutFieldAndHold', async (document, window, id, value) => {
  if (!applyEdit(document, window, id, value)) return;
  await new Promise((resolve) => { window.setTimeout(resolve, 4000); });
});

const toggle = registerCustomAction('fuzzCheckoutToggle', async (document, window, selector) => {
  if (window.location.pathname !== '/checkout' || !toggleSelectors.includes(selector)) return;
  const element = document.querySelector(selector);
  if (element && !element.disabled && element.type === 'checkbox') element.click();
});

const region = registerCustomAction('fuzzCheckoutRegion', async (document, window, id, value) => {
  if (window.location.pathname !== '/checkout'
    || !['shipping_region', 'billing_region'].includes(id)) return;
  const element = document.getElementById(id);
  if (!element || element.disabled
    || ![...element.options].some((option) => option.value === value)) return;
  element.value = value;
  element.dispatchEvent(new window.Event('change', { bubbles: true }));
});

const restore = registerCustomAction('restoreCheckoutFields', async (document, window) => {
  if (window.location.pathname !== '/checkout') return;
  const values = {
    firstname: testGuest.firstName,
    lastname: testGuest.lastName,
    street: '100 Test Street',
    city: testGuest.city,
    postcode: testGuest.postCode,
    telephone: testGuest.telephone,
  };
  const edits = [
    ['customer-email', testGuest.email],
    ...['shipping', 'billing'].flatMap((prefix) => Object.entries(values)
      .map(([field, value]) => [`${prefix}_${field}`, value])),
  ];
  for (let index = 0; index < edits.length; index += 1) {
    const [id, value] = edits[index];
    const element = document.getElementById(id);
    if (element && !element.disabled && element.getBoundingClientRect().height > 0) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(element, value);
      element.dispatchEvent(new window.Event('input', { bubbles: true }));
      element.dispatchEvent(new window.Event('change', { bubbles: true }));
      element.dispatchEvent(new window.Event('blur', { bubbles: true }));
      // Re-query each field after asynchronous address-form rerenders.
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => { window.setTimeout(resolve, 100); });
    }
  }
});

const navigate = registerCustomAction('fuzzCheckoutNavigate', async (_document, window, path) => {
  if (!['/cart', '/checkout'].includes(path)) return;
  window.location.assign(path);
});

const pause = registerCustomAction('waitForCheckoutFuzz', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 250); });
});

const exploring = () => checkoutState.current.prepared && !checkoutState.current.attempted;

export const campaignBootstrap = checkoutExploration.when(() => !checkoutState.current.prepared);

export const checkoutMutations = weighted([
  [12, actions(() => campaignState.current.fields.flatMap((id) => fieldValues(id)
    .map((value) => edit(id, value)))).when(exploring)],
  [4, actions(() => campaignState.current.fields.flatMap((id) => fieldValues(id)
    .map((value) => hold(id, value)))).when(exploring)],
  [3, actions(() => campaignState.current.toggles
    .map((selector) => toggle(selector))).when(exploring)],
  [2, actions(() => campaignState.current.regions
    .map(({ id, value }) => region(id, value))).when(exploring)],
  [2, actions(() => (campaignState.current.path === '/checkout' ? [restore()] : [])).when(exploring)],
  [1, actions(() => ['/cart', '/checkout'].map((path) => navigate(path))).when(exploring)],
  [5, actions(() => [pause()])],
]);

export const campaignNeverPlacesOrders = always(() => !checkoutState.current.attempted
  && checkoutState.current.orderCount === 0 && !campaignState.current.observedOrder);

export const campaignStaysInScope = always(() => (
  ['/cart', '/checkout'].includes(campaignState.current.path)
));

export const checkoutAmountsAreValid = always(() => campaignState.current.amountsValid);

// Every backend error must be followed by newly visible error UI before the shopper's next
// page, unless a later save of the same operation is accepted first. Feedback for any field
// counts, so concurrent unrelated hints can mask a silent error.
const resolved = (error) => error.shown || error.superseded;
export const backendErrorsAreShown = always(() => {
  const { page, errors } = backend.current;
  const pending = errors.filter((error) => !resolved(error)).map((error) => error.at);
  return eventually(() => backend.current.page !== page
    || pending.every((at) => backend.current.errors.some((error) => error.at === at
      && resolved(error)))).within(4, 'seconds');
});

// While "bill to shipping" is checked, the cart's server billing address must converge on its
// shipping address, as reported by the latest address mutation. Inconclusive when no full
// addresses were seen on this page, or when the latest address save was rejected.
export const billingFollowsShipping = always(() => {
  const { page } = backend.current;
  return eventually(() => {
    const { addresses, lastAddressErrorAt } = backend.current;
    return backend.current.page !== page || campaignState.current.billToShipping !== true
      || !addresses || addresses.billing === addresses.shipping
      || lastAddressErrorAt >= addresses.at;
  }).within(5, 'seconds');
});
