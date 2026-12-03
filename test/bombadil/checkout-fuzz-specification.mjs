import {
  always, eventually, Pure, Thunk,
} from '@antithesishq/bombadil';
import {
  actions, extract, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { backendProbe, checkoutState } from './checkout-state.mjs';
import {
  captureCheckoutForm, cartAmountsAreValid, checkoutFieldIds, displayedAmount, emailRaceDelays,
  emailRaceValues, fieldValues, methodRadioNames, orderCheckoutProblems, orderEmailProblems,
  renderedCartMismatches, renderedFormMismatches, savedAddressRadioNames, toggleSelectors,
} from './checkout-fuzz-policy.mjs';
import { testGuest } from './checkout-policy.mjs';
import { filterConsoleErrors } from './console-policy.mjs';
import {
  applyEdit, checkoutRaceValues, checkoutThenPlaceOrder, offlinePayments, safePlaceOrderButton,
} from './checkout-race-actions.mjs';
import { addressControlProblems, captureAddressControls } from './checkout-address-policy.mjs';
import { chooseCountry, readCountryRules } from './checkout-address-actions.mjs';
import { feedbackContext } from './checkout-feedback-policy.mjs';
import {
  addressThenShippingMethod, methodReadbackState, pendingMethodRejections, verifyRejectedMethod,
} from './checkout-method-actions.mjs';
import { swarmState } from './swarm-actions.mjs';
import { swarmAllows } from './swarm-policy.mjs';

export { chooseSwarm } from './swarm-actions.mjs';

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
    countryRules: probe.countryRules,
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
        cart: Object.fromEntries(Object.entries(probe.cartHistory).flatMap(([key, history]) => {
          const previous = history.filter((entry) => entry.at <= order.at)
            .reduce((latest, entry) => (!latest || entry.at >= latest.at ? entry : latest), null);
          return previous ? [[key, previous.value]] : [];
        })),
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
    addressControls: captureAddressControls(document),
    fieldValues: Object.fromEntries([...checkoutFieldIds, 'shipping_region', 'billing_region']
      .filter((id) => visible(document.getElementById(id)))
      .map((id) => [id, document.getElementById(id)?.value ?? null])),
    toggles: toggleSelectors.filter((selector) => visible(document.querySelector(selector)?.closest('label')
      || document.querySelector(selector))),
    toggleValues: Object.fromEntries(toggleSelectors.filter((selector) => (
      visible(document.querySelector(selector)?.closest('label') || document.querySelector(selector))
    )).map((selector) => [
      selector, document.querySelector(selector)?.checked ?? null,
    ])),
    regions: ['shipping_region', 'billing_region'].flatMap((id) => {
      const element = document.getElementById(id);
      return visible(element) && element.options
        ? [...element.options].filter((option) => option.value && !option.disabled)
          .map((option) => ({ id, value: option.value }))
        : [];
    }),
    amountsValid: cartAmountsAreValid(cart),
    billToShipping: document.querySelector(toggleSelectors[0])?.checked ?? null,
    methods: [...methodRadioNames, ...savedAddressRadioNames].flatMap((name) => [...document.querySelectorAll(`input[name="${name}"]`)]
      .filter((input) => visible(input.closest('label') || input))
      .map((input) => ({ name, value: input.value, checked: input.checked }))),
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
    form: captureCheckoutForm(document),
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

const rejectedMethodChecks = extract(({ window }) => ({
  page: backendProbe(window).page,
  ...methodReadbackState(window),
  pending: window.sessionStorage.getItem('bombadil-checkout-prepared')
    ? pendingMethodRejections(window).map(({ at }) => at) : [],
  addressMethodRaces: backendProbe(window).addressMethodRaces || [],
}));

export const rejectedMethodsMatchFreshCart = always(() => rejectedMethodChecks.current.checks
  .every((check) => check.differences.length === 0));

export const rejectedMethodReadbackCompletes = always(() => {
  const { page, pending, error } = rejectedMethodChecks.current;
  if (error) return false;
  return eventually(() => rejectedMethodChecks.current.page !== page
    || pending.every((at) => rejectedMethodChecks.current.checked.includes(at))).within(20, 'seconds');
});

export const rejectedMethodReadbacks = actions(() => [verifyRejectedMethod()])
  .when(() => rejectedMethodChecks.current.pending.length > 0
    && !rejectedMethodChecks.current.running);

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
  if (!element || element.disabled || !element.options
    || ![...element.options].some((option) => option.value === value && !option.disabled)) return;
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

const exploring = () => checkoutState.current.prepared && !checkoutState.current.attempted
  && !rejectedMethodChecks.current.running && !rejectedMethodChecks.current.pending.length;

export const campaignBootstrap = checkoutExploration.when(() => !checkoutState.current.prepared
  && Boolean(swarmState.current.profile)
  && !rejectedMethodChecks.current.running && !rejectedMethodChecks.current.pending.length);

const enabled = (group) => () => exploring() && swarmAllows(swarmState.current.profile, group);
export const checkoutMutations = weighted([
  [3, actions(() => {
    if (campaignState.current.path !== '/checkout'
      || !campaignState.current.addressControls.length) return [];
    if (!backend.current.countryRules) return [readCountryRules()];
    return campaignState.current.addressControls.flatMap(({ kind, country, countries }) => countries
      .filter((value) => value !== country).map((value) => chooseCountry(kind, value)));
  }).when(enabled('country'))],
  [12, actions(() => campaignState.current.fields.flatMap((id) => fieldValues(id)
    .map((value) => edit(id, value)))).when(enabled('field'))],
  [4, actions(() => campaignState.current.fields.flatMap((id) => fieldValues(id)
    .map((value) => hold(id, value)))).when(enabled('hold'))],
  [3, actions(() => campaignState.current.toggles
    .map((selector) => toggle(selector))).when(enabled('toggle'))],
  [3, actions(() => campaignState.current.methods
    .map(({ name, value }) => method(name, value))).when(enabled('method'))],
  [8, actions(() => {
    const {
      path, fields, fieldValues: values, methods,
    } = campaignState.current;
    if (path !== '/checkout') return [];
    return fields.filter((id) => id.startsWith('shipping_') && checkoutRaceValues[id])
      .flatMap((id) => checkoutRaceValues[id].filter((value) => value !== values[id])
        .flatMap((value) => methods.filter(({ name, checked }) => (
          name === 'shipping-method' && !checked
        )).flatMap(({ value: choice }) => emailRaceDelays
          .map((delay) => addressThenShippingMethod(id, value, choice, delay)))));
  }).when(enabled('addressMethod'))],
  [2, actions(() => campaignState.current.regions
    .map(({ id, value }) => region(id, value))).when(enabled('region'))],
  [2, actions(() => (campaignState.current.path === '/checkout' ? [restore()] : [])).when(enabled('restore'))],
  [1, actions(() => ['/cart', '/checkout'].map((path) => navigate(path))).when(enabled('navigate'))],
  [4, actions(() => {
    const {
      path, emailVisible, placeOrderReady, paymentMethod,
    } = campaignState.current;
    return path === '/checkout' && emailVisible && placeOrderReady
      && offlinePayments.includes(paymentMethod)
      ? emailRaceValues.flatMap((value) => emailRaceDelays
        .map((delay) => emailThenPlaceOrder(value, delay)))
      : [];
  }).when(enabled('emailOrder'))],
  [15, actions(() => {
    const {
      path, fields, fieldValues: currentValues, methods, placeOrderReady, paymentMethod,
    } = campaignState.current;
    if (path !== '/checkout' || !placeOrderReady || !offlinePayments.includes(paymentMethod)) return [];
    const addresses = fields.filter((id) => checkoutRaceValues[id])
      .flatMap((id) => checkoutRaceValues[id].filter((value) => value !== currentValues[id])
        .flatMap((value) => emailRaceDelays
          .map((delay) => checkoutThenPlaceOrder('address', id, value, delay))));
    const choices = methods.filter(({ name, value, checked }) => !checked
      && methodRadioNames.includes(name)
      && (name !== 'payment-method' || offlinePayments.includes(value)))
      .flatMap(({ name, value }) => emailRaceDelays
        .map((delay) => checkoutThenPlaceOrder('method', name, value, delay)));
    return [...addresses, ...choices];
  }).when(enabled('checkoutOrder'))],
  [5, actions(() => [pause()])],
]);

export const campaignNeverPlacesOrders = always(() => !checkoutState.current.attempted
  && checkoutState.current.orderCount === 0 && !campaignState.current.observedOrder);

export const swarmProfileStaysFixed = always(() => {
  const { profile } = swarmState.current;
  return !profile || always(() => swarmState.current.profile === profile);
});

export const campaignStaysInScope = always(() => (
  ['/cart', '/checkout'].includes(campaignState.current.path)
));

export const checkoutAmountsAreValid = always(() => campaignState.current.amountsValid);

// Every backend error must be followed by newly visible error UI before the shopper's next
// page, unless a later save of the same operation is accepted first. Feedback for any field
// counts, so concurrent unrelated hints can mask a silent error.
const resolved = (error) => error.shown || error.superseded;
function feedbackIsShown(addressOnly) {
  const { page, errors } = backend.current;
  const acknowledged = (error) => (addressOnly
    ? error.addressShown || error.superseded : resolved(error));
  const pending = errors.filter((error) => (!addressOnly || error.addressKind)
    && !acknowledged(error));
  // Label each obligation separately so a late retry or newer rejection cannot change its cause.
  return pending.reduce((formula, error) => formula.and(eventually(new Thunk(
    feedbackContext(page, error),
    () => new Pure('feedback shown or rejection superseded', backend.current.page !== page
      || backend.current.errors.some((current) => current.at === error.at
        && acknowledged(current))),
  )).within(4, 'seconds')), new Pure('no pending feedback', true));
}

export const backendErrorsAreShown = always(() => feedbackIsShown(false));

export const addressErrorsAreShown = always(() => feedbackIsShown(true));

export const addressFieldsFollowCountry = always(() => {
  const { page } = backend.current;
  const selected = campaignState.current.addressControls;
  return eventually(() => backend.current.page !== page
    || campaignState.current.path !== '/checkout'
    || selected.every((form) => {
      const current = campaignState.current.addressControls.find(({ kind }) => kind === form.kind);
      return !current || current.country !== form.country
        || addressControlProblems(current, backend.current.countryRules).length === 0;
    })).within(3, 'seconds');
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

export const placeOrderUsesShownCheckout = always(() => backend.current.blockedOrders
  .every((order) => orderCheckoutProblems(order).length === 0));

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
