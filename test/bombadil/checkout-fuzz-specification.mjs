import { always, eventually } from '@antithesishq/bombadil';
import {
  actions, extract, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { checkoutState } from './checkout-state.mjs';
import {
  breaksServerRule, cartAmountsAreValid, checkoutFieldIds, fieldValues,
  serverValidationErrors, toggleSelectors,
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

const campaignConsole = extract((snapshot) => {
  const errors = filterConsoleErrors(snapshot.console);
  return {
    unexpected: errors.filter((entry) => !(entry.message in serverValidationErrors)),
    rejectedFields: [...new Set(errors.flatMap((entry) => serverValidationErrors[entry.message]
      || []))],
  };
});

// Expected server rejections are checked by serverRejectionsAreShown instead.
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
    feedback: Object.fromEntries([...new Set(Object.values(serverValidationErrors).flat())]
      .map((id) => {
        const shown = document.getElementById(id);
        const element = visible(shown) ? shown : null;
        const field = element?.closest('.dropin-field') || element?.parentElement?.parentElement;
        const hint = [...(field?.querySelectorAll('.dropin-field__hint--error') || [])]
          .some((node) => node.textContent.trim() && node.getBoundingClientRect().height > 0);
        return [id, { value: element ? element.value : null, hint }];
      })),
    observedOrder: window.sessionStorage.getItem('bombadil-order-number') || '',
  };
});

const edit = registerCustomAction('fuzzCheckoutField', async (document, window, id, value) => {
  if (window.location.pathname !== '/checkout' || !fieldValues(id).includes(value)) return;
  const element = document.getElementById(id);
  if (!element || element.disabled || element.closest('[hidden], [inert]')) return;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  element.focus();
  setter.call(element, value);
  element.dispatchEvent(new window.Event('input', { bubbles: true }));
  element.dispatchEvent(new window.Event('change', { bubbles: true }));
  element.blur();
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

// When the server rejects a value the shopper still sees, the field must show an error.
export const serverRejectionsAreShown = always(() => {
  const { path, feedback } = campaignState.current;
  const pending = campaignConsole.current.rejectedFields
    .filter((id) => breaksServerRule(id, feedback[id]?.value))
    .map((id) => [id, feedback[id].value]);
  return eventually(() => campaignState.current.path !== path
    || pending.every(([id, value]) => campaignState.current.feedback[id]?.hint
      || campaignState.current.feedback[id]?.value !== value)).within(3, 'seconds');
});
