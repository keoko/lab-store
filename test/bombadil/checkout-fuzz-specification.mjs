import { always, eventually } from '@antithesishq/bombadil';
import {
  actions, extract, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { backendProbe, checkoutState } from './checkout-state.mjs';
import {
  cartAmountsAreValid, checkoutFieldIds, displayedAmount, emailRaceDelays, emailRaceValues,
  fieldValues, methodRadioNames, orderEmailProblems, renderedCartMismatches,
  renderedFormMismatches, savedAddressRadioNames, toggleSelectors,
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
  // Campaigns never send order requests; see fuzzEmailThenPlaceOrder.
  probe.blockOrders = true;
  return {
    page: probe.page,
    now: Math.round(window.performance.now()),
    errors: probe.backendErrors.map((error) => ({ ...error, at: Math.round(error.at) })),
    addresses: probe.addresses,
    lastAddressErrorAt: probe.lastAddressErrorAt,
    cart: probe.cart,
    lastMethodErrorAt: probe.lastMethodErrorAt,
    addressBook: probe.addressBook,
    addressBookBaseline: window.sessionStorage.getItem('bombadil-address-book'),
    saveFlagMismatches: probe.saveFlagMismatches,
    inFlight: probe.inFlight,
    lastResponseAt: Math.round(probe.lastResponseAt),
    lastInputAt: Math.round(probe.lastInputAt),
    // Each order request with the latest cart email whose response arrived before it.
    blockedOrders: probe.blockedOrders.map((order) => {
      const confirmed = probe.cartEmails.filter((entry) => entry.at <= order.at)
        .reduce((latest, entry) => (!latest || entry.at >= latest.at ? entry : latest), null);
      return {
        ...order,
        at: Math.round(order.at),
        cartEmailKnown: Boolean(confirmed),
        cartEmail: confirmed?.value ?? null,
      };
    }),
    blockedOrderCount: probe.blockedOrderCount,
  };
});

// Drop-ins log backend errors as "FetchError: ..." after the response; those are judged by
// backendErrorsAreShown instead. Errors for a blocked order request are expected too. Other
// console errors, or ones without a recent backend error on the same page, still fail.
const campaignConsole = extract((snapshot) => {
  const errors = filterConsoleErrors(snapshot.console);
  const probe = backendProbe(snapshot.window);
  const now = snapshot.window.performance.now();
  const recentBackendError = probe.backendErrors.some((error) => now - error.at < 10000);
  const recentBlockedOrder = probe.blockedOrders.some((order) => now - order.at < 10000);
  return {
    unexpected: errors.filter((entry) => !((recentBackendError || recentBlockedOrder)
      && entry.message.startsWith('FetchError: '))
      && !(recentBlockedOrder && entry.message.includes('Bombadil blocked this order request'))),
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
    methods: [...methodRadioNames, ...savedAddressRadioNames].flatMap((name) => [...document.querySelectorAll(`input[name="${name}"]`)]
      .filter((input) => visible(input.closest('label') || input))
      .map((input) => ({ name, value: input.value }))),
    shippingMethod: document.querySelector('input[name="shipping-method"]:checked')?.value ?? null,
    paymentMethod: document.querySelector('input[name="payment-method"]:checked')?.value ?? null,
    poReference: document.getElementById('reference-number')?.value.trim() ?? '',
    summary: visible(document.querySelector('.cart-order-summary__total')) ? {
      total: displayedAmount(document.querySelector('.cart-order-summary__total')?.textContent),
      shipping: displayedAmount(document.querySelector('.checkout-estimate-shipping__price')?.textContent),
    } : null,
    rendered: visible(document.querySelector('.cart-order-summary__total'))
      && document.querySelector('.checkout__cart-summary [data-testid="cart-list"]') ? {
        items: [...document.querySelectorAll('.checkout__cart-summary .dropin-cart-item')].map((item) => {
          const quantity = item.querySelector('.dropin-cart-item__quantity__number')
            || item.querySelector('.dropin-cart-item__price__quantity');
          const prices = [...item.querySelectorAll('.dropin-cart-item__row-total .dropin-price')]
            .filter((price) => !price.classList.contains('dropin-price--strikethrough'));
          return {
            sku: item.querySelector('[data-testid="cart-list-item-sku"]')?.textContent.trim() ?? null,
            quantity: quantity ? Number.parseFloat(quantity.textContent) : null,
            rowTotal: displayedAmount(prices.at(-1)?.textContent),
          };
        }),
        subtotal: displayedAmount(document.querySelector('.checkout__order-summary [data-testid="subtotal"]')?.textContent),
        shipping: displayedAmount(document.querySelector('.checkout-estimate-shipping__price')?.textContent),
        total: displayedAmount(document.querySelector('.cart-order-summary__total')?.textContent),
      } : null,
    placeOrderReady: Boolean(visible(document.querySelector('.checkout-place-order__button'))),
    form: (() => {
      const shown = (selector) => [...document.querySelectorAll(selector)].some(visible);
      const address = (kind) => {
        if (!visible(document.getElementById(`${kind}_firstname`))) return null;
        const value = (field) => document.getElementById(`${kind}_${field}`)?.value ?? '';
        const region = document.getElementById(`${kind}_region`);
        const scope = `.checkout__${kind}-form`;
        return {
          ...Object.fromEntries(['firstname', 'lastname', 'company', 'city', 'postcode',
            'telephone', 'vat_id'].map((field) => [field, value(field)])),
          street: [value('street'), value('street_multiline_2')],
          country: value('country_code'),
          // Region selects use "CODE,id" values; free-text regions hold the label.
          region: region?.tagName === 'SELECT' ? region.value.split(',')[0] : region?.value ?? '',
          regionIsCode: region?.tagName === 'SELECT',
          // The drop-in marks required fields with aria-required and blocks Place order
          // while one is empty; whitespace-only values pass its validation.
          valid: [...document.querySelectorAll(`${scope} input, ${scope} select`)]
            .every((element) => element.validity.valid
              && !(element.getAttribute('aria-required') === 'true' && element.value === ''))
            && !shown(`${scope} .dropin-field__hint--error`),
        };
      };
      const email = document.getElementById('customer-email');
      return {
        email: visible(email) ? { value: email.value, valid: email.validity.valid } : null,
        shipping: address('shipping'),
        billing: address('billing'),
        billToShipping: document.querySelector(toggleSelectors[0])?.checked ?? null,
      };
    })(),
    observedOrder: window.sessionStorage.getItem('bombadil-order-number') || '',
    signedIn: document.cookie.includes('auth_dropin_user_token='),
    ready: Boolean(document.querySelector('#customer-email, .checkout__shipping-form input, '
      + '.checkout__billing-form input')),
    emailVisible: Boolean(visible(document.getElementById('customer-email'))),
    shippingUi: [...document.querySelectorAll('.checkout__shipping-form input, '
      + 'input[name="shipping-method"]')].some((element) => visible(element.closest('label') || element)),
    savedAddresses: Object.fromEntries(['shipping', 'billing'].map((kind, index) => {
      const radios = [...document.querySelectorAll(`.checkout__${kind}-form input[name="${savedAddressRadioNames[index]}"]`)];
      return [kind, {
        offered: radios.map((radio) => radio.value).filter((value) => value !== '0'),
        selected: radios.find((radio) => radio.checked)?.value ?? null,
      }];
    })),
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

const method = registerCustomAction('fuzzCheckoutMethod', async (document, window, name, value) => {
  if (window.location.pathname !== '/checkout'
    || ![...methodRadioNames, ...savedAddressRadioNames].includes(name)) return;
  const input = [...document.querySelectorAll(`input[name="${name}"]`)]
    .find((candidate) => candidate.value === value);
  if (input && !input.disabled && !input.checked) input.click();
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

// Offline payment methods, which place the order with a single GraphQL mutation. Hosted
// card fields (Payment Services) submit outside the page's fetch and are never clicked.
const offlinePayments = ['checkmo', 'banktransfer', 'cashondelivery', 'purchaseorder', 'free'];

// The Place order button, only while clicking it cannot place an order: the probe answers
// order requests in the page (its fetch wrapper is live and blocking), an offline payment
// is selected, and the button is the drop-in's plain button rather than a form submit.
function safePlaceOrderButton(document, window) {
  const probe = window.bombadilFetchProbe;
  const button = document.querySelector('.checkout-place-order__button');
  const safe = window.location.pathname === '/checkout' && probe?.blockOrders === true
    && typeof probe.fetch === 'function' && window.fetch === probe.fetch
    && offlinePayments.includes(document.querySelector('input[name="payment-method"]:checked')?.value)
    && button && button.type === 'button' && !button.form && !button.disabled;
  return safe ? button : null;
}

// Types a guest email and clicks Place order `delay` ms later, the way a shopper who edits
// the email and goes straight for the button would (the edit blurs the field, which starts
// the drop-in's email save immediately). It then holds until the order request is issued
// or the click's handling ends (at most 10 s): the drop-in covers the page with a spinner
// meanwhile, so no other action may edit the form underneath it.
const emailThenPlaceOrder = registerCustomAction('fuzzEmailThenPlaceOrder', async (document, window, value, delay) => {
  const sleep = (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
  if (!emailRaceValues.includes(value) || !emailRaceDelays.includes(delay)
    || !safePlaceOrderButton(document, window)
    || !applyEdit(document, window, 'customer-email', value)) return;
  if (delay) await sleep(delay);
  const button = safePlaceOrderButton(document, window);
  if (!button) return;
  const probe = window.bombadilFetchProbe;
  const before = probe.blockedOrderCount;
  const clickedAt = window.performance.now();
  button.click();
  while (window.performance.now() - clickedAt < 10000) {
    // eslint-disable-next-line no-await-in-loop
    await sleep(100);
    if (probe.blockedOrderCount > before) return;
    const current = document.querySelector('.checkout-place-order__button');
    if (window.performance.now() - clickedAt >= 1000 && probe.inFlight === 0
      && current && !current.disabled) return;
  }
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
  [3, actions(() => campaignState.current.methods
    .map(({ name, value }) => method(name, value))).when(exploring)],
  [2, actions(() => campaignState.current.regions
    .map(({ id, value }) => region(id, value))).when(exploring)],
  [2, actions(() => (campaignState.current.path === '/checkout' ? [restore()] : [])).when(exploring)],
  [1, actions(() => ['/cart', '/checkout'].map((path) => navigate(path))).when(exploring)],
  [4, actions(() => {
    const {
      path, emailVisible, placeOrderReady, paymentMethod,
    } = campaignState.current;
    return path === '/checkout' && emailVisible && placeOrderReady
      && offlinePayments.includes(paymentMethod)
      ? emailRaceValues.flatMap((value) => emailRaceDelays
        .map((delay) => emailThenPlaceOrder(value, delay)))
      : [];
  }).when(exploring)],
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

// The checked shipping and payment radios must converge on the cart's saved selections, as
// reported by the latest cart response. Inconclusive until the server has reported the
// selection, while the latest method save is rejected, while the server has no selection
// because no full address has been saved yet, and for purchase order without a reference
// number (the drop-in saves it only once one is entered). Registered checkouts chain address,
// billing, shipping and payment saves, so the window is 10 seconds.
export const selectedMethodsMatchServer = always(() => {
  const { page } = backend.current;
  return eventually(() => {
    const { cart, lastMethodErrorAt, addresses } = backend.current;
    const { shippingMethod, paymentMethod, poReference } = campaignState.current;
    const agrees = (selected, server, saved) => selected === null || !server
      || server.at <= lastMethodErrorAt || (saved === null && !addresses) || selected === saved;
    return backend.current.page !== page
      || (agrees(shippingMethod, cart.shipping, cart.shipping?.value?.code ?? null)
        && ((paymentMethod === 'purchaseorder' && !poReference)
          || agrees(paymentMethod, cart.payment, cart.payment?.value ?? null)));
  }).within(10, 'seconds');
});

// The order summary's Total and Shipping must converge on the cart's grand total and selected
// shipping amount. Inconclusive while the summary is hidden or a value is not reported.
const sameAmount = (shown, server) => shown === null || server == null
  || Math.abs(shown - server) < 0.005;
export const summaryMatchesServer = always(() => {
  const { page } = backend.current;
  return eventually(() => {
    const { cart } = backend.current;
    const { summary } = campaignState.current;
    return backend.current.page !== page || !summary
      || (sameAmount(summary.total, cart.grandTotal?.value)
        && sameAmount(summary.shipping, cart.shipping?.value?.amount));
  }).within(5, 'seconds');
});

// Whenever the shopper could press Place order, what they see must be exactly the server
// cart, as reported by the latest cart responses on this page:
// - the line items (SKU, quantity, row total), subtotal, shipping and total;
// - once no field has been edited for 2 seconds, the email and every visible address form
//   that passes client validation (a hidden billing form billed to shipping must match the
//   shipping form).
// Unlike the convergence properties above there is no grace window: it is judged in every
// state where GraphQL has been idle for 2 seconds, which leaves drop-ins time to render their
// latest response. Values the server has not reported on this page are not judged.
export const placeOrderReflectsServer = always(() => {
  const {
    now, inFlight, lastResponseAt, lastInputAt, cart,
  } = backend.current;
  const {
    path, placeOrderReady, rendered, form,
  } = campaignState.current;
  if (path !== '/checkout' || !placeOrderReady || inFlight > 0
    || now - lastResponseAt < 2000) return true;
  const server = Object.fromEntries(Object.entries(cart).map(([key, { value }]) => [key, value]));
  return (!rendered || renderedCartMismatches(rendered, server).length === 0)
    && (now - lastInputAt < 2000 || renderedFormMismatches(form, server).length === 0);
});

// Every order request the page issues (blocked by the probe) must carry the email the
// shopper sees: no guest email save may still be awaiting its response, and the cart email
// the latest response reported must equal the visible email. Requests are compared at the
// moment they are issued; a save in flight races the order on the server.
export const placeOrderUsesShownEmail = always(() => backend.current.blockedOrders
  .every((order) => orderEmailProblems(order).length === 0));

// Signed-in customers check out without the guest email field.
export const signedInCheckoutHasNoEmail = always(() => campaignState.current.path !== '/checkout'
  || !campaignState.current.signedIn || !campaignState.current.emailVisible);

// The shipping step is shown exactly when the server cart needs shipping. Inconclusive until a
// cart response reports `is_virtual` and the checkout has rendered.
export const shippingStepMatchesCart = always(() => {
  const { page } = backend.current;
  return eventually(() => {
    const isVirtual = backend.current.cart.isVirtual?.value;
    const { path, ready, shippingUi } = campaignState.current;
    return backend.current.page !== page || path !== '/checkout' || !ready
      || typeof isVirtual !== 'boolean' || isVirtual === !shippingUi;
  }).within(5, 'seconds');
});

const sameIds = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// Each address selector offers exactly the customer's saved addresses (plus "new address").
// Inconclusive until the address book is reported; the shipping selector is not judged for
// virtual carts.
export const savedAddressesAreOffered = always(() => {
  const { page } = backend.current;
  return eventually(() => {
    const { addressBook, cart } = backend.current;
    const { path, signedIn, savedAddresses } = campaignState.current;
    if (backend.current.page !== page || path !== '/checkout' || !signedIn || !addressBook) return true;
    const ids = addressBook.entries.map((entry) => entry.id);
    return (cart.isVirtual?.value === true || sameIds(savedAddresses.shipping.offered, ids))
      && sameIds(savedAddresses.billing.offered, ids);
  }).within(5, 'seconds');
});

// A selected saved address must become the cart's address, as reported by the latest address
// mutation. Billing is judged only while "bill to shipping" is unchecked. Inconclusive
// without a full cart address or address book on this page, or after a rejected save.
export const selectedSavedAddressIsUsed = always(() => {
  const { page } = backend.current;
  return eventually(() => {
    const { addresses, addressBook, lastAddressErrorAt } = backend.current;
    const { savedAddresses, billToShipping } = campaignState.current;
    if (backend.current.page !== page || !addresses || !addressBook
      || lastAddressErrorAt >= addresses.at) return true;
    const expected = (kind) => addressBook.entries
      .find((entry) => entry.id === savedAddresses[kind].selected)?.key;
    return ['shipping', 'billing'].every((kind) => {
      const key = expected(kind);
      return !key || (kind === 'billing' && billToShipping !== false) || addresses[kind] === key;
    });
  }).within(5, 'seconds');
});

// Campaigns never place orders, so the customer's address book must stay as seeded.
export const addressBookIsUnchanged = always(() => {
  const { addressBook, addressBookBaseline } = backend.current;
  return !addressBook || !addressBookBaseline
    || JSON.stringify(addressBook.entries) === addressBookBaseline;
});

// Address saves must send the "save in address book" checkbox state.
export const saveInAddressBookIsSent = always(() => (
  backend.current.saveFlagMismatches.length === 0));
