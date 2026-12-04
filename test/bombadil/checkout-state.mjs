import { extract } from '@antithesishq/bombadil/browser';
import {
  addressSaveFlag, captureCheckoutForm, checkoutSaveOperation, isOrderMutation,
  serverAddressBook, serverAddresses, serverCart,
} from './checkout-fuzz-policy.mjs';
import { checkoutMode } from './checkout-policy.mjs';
import { countryRulesFromResponse } from './checkout-address-policy.mjs';
import { emailRequestValue } from './checkout-feedback-policy.mjs';

export const checkoutState = extract(({ document, window }) => {
  let quantity = 0;
  try {
    quantity = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null')
      ?.totalQuantity || 0;
  } catch {
    // The shared cache property reports malformed JSON.
  }
  const preparedAt = Number(window.sessionStorage.getItem('bombadil-checkout-prepared') || 0);
  const attemptedAt = Number(window.sessionStorage.getItem('bombadil-order-attempted') || 0);
  const terms = [...document.querySelectorAll('.checkout__terms-and-conditions input[type="checkbox"]')];
  return {
    path: window.location.pathname,
    quantity,
    seeded: window.sessionStorage.getItem('bombadil-checkout-seeded') === 'true',
    customerMode: checkoutMode(window).customer,
    customerCreated: Boolean(window.sessionStorage.getItem('bombadil-customer-created')),
    customerReady: Boolean(window.sessionStorage.getItem('bombadil-customer-ready')),
    // A setup still running in the page (custom actions may be abandoned while it continues).
    customerSeeding: Boolean(window.sessionStorage.getItem('bombadil-customer-seeding')),
    customerAttempts: Number(window.sessionStorage.getItem('bombadil-customer-attempts') || 0),
    customerError: window.sessionStorage.getItem('bombadil-customer-error') || '',
    signedIn: document.cookie.includes('auth_dropin_user_token='),
    cartId: /(?:^|;\s*)DROPIN__CART__CART-ID=[^;]+/.test(document.cookie),
    prepared: preparedAt > 0,
    preparedAge: preparedAt ? Date.now() - preparedAt : 0,
    attempted: attemptedAt > 0,
    orderNumber: window.sessionStorage.getItem('bombadil-order-number') || '',
    orderCount: Number(window.sessionStorage.getItem('bombadil-order-count') || 0),
    cartReady: document.querySelector('.commerce-cart')?.dataset.blockStatus === 'loaded',
    checkoutReady: Boolean(document.querySelector('#customer-email, .checkout__shipping-form input, '
      + '.checkout__billing-form input')),
    termsAccepted: terms.every((term) => term.checked),
    offlinePayment: Boolean(document.querySelector('input[name="payment-method"][value="checkmo"]:checked')),
    shippingSelected: Boolean(document.querySelector('input[name="shipping-method"]:checked')),
    confirmation: document.title === 'Order Confirmation'
      && Boolean(document.querySelector('.order-confirmation__header')?.textContent.trim()),
    error: Boolean(document.querySelector('.checkout__server-error')?.textContent.trim()),
  };
});

// Error UI the shopper can see: field hints, alert banners, inline alerts and checkout errors.
export const feedbackSelector = '.dropin-field__hint--error, .dropin-alert-banner, '
  + '.dropin-in-line-alert, [role="alert"], .checkout__server-error';

function operationName(args) {
  const body = typeof args[1]?.body === 'string' ? args[1].body : '';
  let source = body || String(args[0]?.url || args[0]);
  try {
    source = decodeURIComponent(source.replace(/\+/g, ' '));
  } catch {
    // Keep the raw source.
  }
  return source.match(/"?operationName"?[=:]\s*"?(\w+)/)?.[1]
    || source.match(/\b(?:mutation|query)\s+(\w+)/)?.[1]
    || source.match(/\{\s*(\w+)/)?.[1] || 'unknown';
}

// Any order mutation (see isOrderMutation), and any non-GET GraphQL request whose body
// cannot be read.
function isOrderRequest(window, args, graphql) {
  const request = args[0] instanceof window.Request ? args[0] : null;
  const body = args[1]?.body;
  const method = String(args[1]?.method || request?.method || 'GET').toUpperCase();
  const opaque = method !== 'GET' && (request !== null || (body != null && typeof body !== 'string'));
  const text = `${String(request?.url || args[0])}\n${typeof body === 'string' ? body : ''}`;
  let decoded = text;
  try {
    decoded = decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    // Keep the raw text.
  }
  return (graphql && opaque) || isOrderMutation(decoded);
}

// Installed on the first snapshot of each page, so earlier requests are not observed.
// Backend errors are timestamped on response arrival, before the page can react, and each
// error requires new feedback. Overlapping requests for one email edit can share its hint.
export function backendProbe(window) {
  if (window.bombadilFetchProbe) return window.bombadilFetchProbe;
  const { document } = window;
  const probe = {
    page: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    inFlight: 0,
    // When the latest GraphQL request settled, in page time.
    lastResponseAt: 0,
    // When the shopper last edited any field, in page time.
    lastInputAt: 0,
    failed: [],
    backendErrors: [],
    lastAddressErrorAt: -1,
    addresses: null,
    lastMethodErrorAt: -1,
    cart: {},
    addressBook: null,
    saveFlagMismatches: [],
    saveBoxChangedAt: { shipping: -Infinity, billing: -Infinity },
    saveBoxChecked: { shipping: null, billing: null },
    visibleFeedback: [],
    addressFeedback: { shipping: [], billing: [] },
    addressFeedbackEvents: { shipping: [], billing: [] },
    feedbackAppearedAt: [],
    countryRules: null,
    countryRulesLoading: false,
    // Set by the fuzz campaign: order requests are then answered in the page, never sent.
    blockOrders: false,
    fetch: null,
    // Guest email saves sent whose response has not arrived yet.
    emailSaves: 0,
    // Cart emails reported by responses, stamped with the response's arrival time.
    cartEmails: [],
    cartHistory: {},
    checkoutSaves: {},
    orderIntent: null,
    blockedOrders: [],
    blockedOrderCount: 0,
  };
  window.bombadilFetchProbe = probe;
  let emailRevision = 0;
  let nextEmailGroup = 0;
  let visibleEmailFeedback = [];
  const emailGroups = new Map();
  const record = (at, operation, messages, save, emailGroup, couponSave) => {
    const addressKind = { shippingaddress: 'shipping', billingaddress: 'billing' }[save] || null;
    if (/address/i.test(operation)) probe.lastAddressErrorAt = Math.max(probe.lastAddressErrorAt, at);
    if (/method/i.test(operation)) probe.lastMethodErrorAt = Math.max(probe.lastMethodErrorAt, at);
    probe.backendErrors.push({
      at,
      operation,
      messages,
      save,
      shown: Boolean(emailGroup?.shown) || probe.feedbackAppearedAt.some((time) => time >= at),
      feedbackGroup: emailGroup?.id ?? null,
      superseded: false,
      addressKind,
      ...(couponSave ? { coupon: true } : {}),
      addressShown: Boolean(addressKind
        && probe.addressFeedbackEvents[addressKind].some((entry) => entry.at >= at
          && (entry.scoped || messages.some((message) => entry.text.includes(message))))),
    });
    if (probe.backendErrors.length > 20) probe.backendErrors.shift();
  };
  const saveBox = (kind) => document.querySelector(`.checkout__${kind}-form input[name="saveAddressBook"]`);
  // An address save must send the "save in address book" checkbox state, unless the checkbox
  // changed within the last 1.5 s: the drop-in debounces saves by about a second and sends the
  // last valid form snapshot, which can predate a later toggle.
  const checkSaveFlag = (args) => {
    const sent = typeof args[1]?.body === 'string' ? addressSaveFlag(args[1].body) : null;
    const box = sent && saveBox(sent.kind);
    const at = window.performance.now();
    if (box && box.checked !== sent.save && at - probe.saveBoxChangedAt[sent.kind] > 1500) {
      probe.saveFlagMismatches.push({
        at: Math.round(at), kind: sent.kind, sent: sent.save, checked: box.checked,
      });
      if (probe.saveFlagMismatches.length > 5) probe.saveFlagMismatches.shift();
    }
  };
  const original = window.fetch;
  // Records what the shopper sees when an order request is issued, then answers it with a
  // GraphQL error instead of sending it.
  const blockOrder = (args) => {
    const field = document.getElementById('customer-email');
    probe.blockedOrderCount += 1;
    probe.blockedOrders.push({
      at: window.performance.now(),
      operation: operationName(args),
      combinedPayment: /set_?payment_?method_?and_?place_?order/i.test(
        `${String(args[0]?.url || args[0])}\n${typeof args[1]?.body === 'string' ? args[1].body : ''}`,
      ),
      emailSaves: probe.emailSaves,
      field: field && field.getBoundingClientRect().height > 0 ? field.value : null,
      checkoutSaves: Object.keys(probe.checkoutSaves),
      ...(probe.orderIntent || {
        form: captureCheckoutForm(document),
        shippingMethod: document.querySelector('input[name="shipping-method"]:checked')?.value ?? null,
        paymentMethod: document.querySelector('input[name="payment-method"]:checked')?.value ?? null,
      }),
    });
    if (probe.blockedOrders.length > 10) probe.blockedOrders.shift();
    return new window.Response(JSON.stringify({
      errors: [{ message: 'Bombadil blocked this order request.' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  window.fetch = async (...args) => {
    const graphql = String(args[0]?.url || args[0]).includes('graphql');
    if (probe.blockOrders && isOrderRequest(window, args, graphql)) return blockOrder(args);
    if (graphql && ['BombadilRejectedMethodCart', 'BombadilSignInCart', 'BombadilPaymentCart', 'BombadilCouponCart']
      .includes(operationName(args))) {
      return original.apply(window, args);
    }
    probe.inFlight += 1;
    const emailSave = graphql && /setGuestEmail/i.test(operationName(args));
    if (emailSave) probe.emailSaves += 1;
    const requestBody = typeof args[1]?.body === 'string' ? args[1].body : '';
    const couponSave = graphql && /apply_?coupons_?to_?cart/i.test(
      `${String(args[0]?.url || args[0])}\n${requestBody}`,
    );
    const save = graphql && checkoutSaveOperation(`${String(args[0]?.url || args[0])}\n${requestBody}`);
    const email = graphql
      ? emailRequestValue(operationName(args), String(args[0]?.url || args[0]), requestBody) : null;
    const emailKey = JSON.stringify([emailRevision, email]);
    if (email !== null && !emailGroups.get(emailKey)?.inFlight) {
      nextEmailGroup += 1;
      emailGroups.set(emailKey, {
        id: nextEmailGroup, revision: emailRevision, email, shown: false, inFlight: 0,
      });
      if (emailGroups.size > 20) emailGroups.delete(emailGroups.keys().next().value);
    }
    const emailGroup = email !== null ? emailGroups.get(emailKey) : null;
    if (emailGroup) emailGroup.inFlight += 1;
    if (save) probe.checkoutSaves[save] = (probe.checkoutSaves[save] || 0) + 1;
    if (graphql) checkSaveFlag(args);
    try {
      const response = await original.apply(window, args);
      const at = window.performance.now();
      if (!response.ok) probe.failed.push(`HTTP ${response.status}`);
      if (graphql && !response.ok) {
        record(at, operationName(args), [`HTTP ${response.status}`], save, emailGroup, couponSave);
      }
      if (graphql && response.ok) {
        response.clone().json().then((body) => {
          const rules = countryRulesFromResponse(body);
          if (rules) probe.countryRules = rules;
          const addresses = serverAddresses(body);
          if (addresses && (!probe.addresses || probe.addresses.at <= at)) {
            probe.addresses = { at, operation: operationName(args), ...addresses };
          }
          const operation = operationName(args);
          const book = serverAddressBook(body);
          if (book && (!probe.addressBook || probe.addressBook.at <= at)) {
            probe.addressBook = { at, entries: book };
          }
          const cart = serverCart(body);
          Object.entries(cart).forEach(([key, value]) => {
            if (!probe.cart[key] || probe.cart[key].at <= at) probe.cart[key] = { at, value };
            const history = probe.cartHistory[key] || [];
            history.push({ at, value });
            if (history.length > 100) history.shift();
            probe.cartHistory[key] = history;
          });
          if ('email' in cart) {
            probe.cartEmails.push({ at, value: cart.email });
            if (probe.cartEmails.length > 20) probe.cartEmails.shift();
          }
          if (!Array.isArray(body?.errors) || !body.errors.length) {
            // A later accepted save of the same operation supersedes earlier rejections.
            probe.backendErrors.forEach((error) => {
              if (error.operation === operation && operation !== 'unknown' && error.at < at) {
                Object.assign(error, { superseded: true });
              }
            });
            return;
          }
          record(
            at,
            operation,
            body.errors
              .map((error) => String(error?.message ?? error).slice(0, 200)),
            save,
            emailGroup,
            couponSave,
          );
        }).catch(() => {});
      }
      return response;
    } catch (error) {
      probe.failed.push(String(error?.message || error).slice(0, 120));
      if (graphql) {
        record(window.performance.now(), operationName(args), ['network error'], save, emailGroup, couponSave);
      }
      throw error;
    } finally {
      probe.inFlight -= 1;
      if (emailGroup) emailGroup.inFlight -= 1;
      if (emailSave) probe.emailSaves -= 1;
      if (save) {
        probe.checkoutSaves[save] -= 1;
        if (!probe.checkoutSaves[save]) delete probe.checkoutSaves[save];
      }
      if (graphql) probe.lastResponseAt = window.performance.now();
    }
  };
  const poll = () => {
    const now = window.performance.now();
    ['shipping', 'billing'].forEach((kind) => {
      const checked = saveBox(kind)?.checked ?? null;
      if (checked !== probe.saveBoxChecked[kind]) {
        // A checkbox appearing or disappearing is not a toggle.
        const toggled = checked !== null && probe.saveBoxChecked[kind] !== null;
        if (toggled) probe.saveBoxChangedAt[kind] = now;
        probe.saveBoxChecked[kind] = checked;
      }
    });
    const texts = [...new Set([...document.querySelectorAll(feedbackSelector)]
      .filter((element) => element.getBoundingClientRect().height > 0)
      .map((element) => element.textContent.trim())
      .filter(Boolean))];
    const emailField = document.getElementById('customer-email');
    const emailFeedback = [...document.querySelectorAll(feedbackSelector)]
      .filter((element) => element.getBoundingClientRect().height > 0
        && !element.closest('[hidden], [inert]')
        && (emailField?.closest('.dropin-field')?.contains(element)
          || element.closest('.checkout__login-form, .checkout-login-form')))
      .map((element) => element.textContent.trim()).filter(Boolean);
    if (emailFeedback.some((text) => !visibleEmailFeedback.includes(text))) {
      emailGroups.forEach((group) => {
        if (group.revision === emailRevision && group.email.trim() === emailField?.value.trim()) {
          group.shown = true;
          probe.backendErrors.forEach((error) => {
            if (error.feedbackGroup === group.id) Object.assign(error, { shown: true });
          });
        }
      });
    }
    visibleEmailFeedback = emailFeedback;
    ['shipping', 'billing'].forEach((kind) => {
      const feedback = [...document.querySelectorAll(feedbackSelector)]
        .filter((element) => element.getBoundingClientRect().height > 0
          && !element.closest('[hidden], [inert]'))
        .map((element) => ({
          text: element.textContent.trim(),
          scoped: Boolean(element.closest(`.checkout__${kind}-form`)),
        })).filter(({ text }) => text);
      const key = ({ text, scoped }) => JSON.stringify([text, scoped]);
      const current = feedback.map(key);
      const appeared = feedback
        .filter((entry) => !probe.addressFeedback[kind].includes(key(entry)));
      const events = appeared.map((entry) => ({ ...entry, at: now }));
      probe.addressFeedbackEvents[kind].push(...events);
      probe.addressFeedbackEvents[kind] = probe.addressFeedbackEvents[kind].slice(-20);
      probe.backendErrors.forEach((error) => {
        if (error.addressKind === kind && error.at <= now
          && appeared.some(({ text, scoped }) => scoped
            || error.messages.some((message) => text.includes(message)))) {
          Object.assign(error, { addressShown: true });
        }
      });
      probe.addressFeedback[kind] = current;
    });
    if (texts.some((text) => !probe.visibleFeedback.includes(text))) {
      probe.feedbackAppearedAt.push(now);
      if (probe.feedbackAppearedAt.length > 20) probe.feedbackAppearedAt.shift();
      probe.backendErrors.forEach((error) => {
        if (error.at <= now) Object.assign(error, { shown: true });
      });
    }
    probe.visibleFeedback = texts;
  };
  document.addEventListener('change', (event) => {
    const kind = ['shipping', 'billing'].find((name) => event.target === saveBox(name));
    if (kind) probe.saveBoxChangedAt[kind] = window.performance.now();
  }, true);
  ['input', 'change'].forEach((type) => document.addEventListener(type, (event) => {
    probe.lastInputAt = window.performance.now();
    if (event.target.id === 'customer-email') emailRevision += 1;
  }, true));
  probe.fetch = window.fetch;
  poll();
  window.setInterval(poll, 100);
  return probe;
}

// Recorded in every checkout trace to explain readiness stalls; not used by properties.
export const loadDiagnostics = extract(({ document, window }) => {
  backendProbe(window);
  const graphql = window.performance.getEntriesByType('resource')
    .filter((entry) => entry.name.includes('graphql'));
  const status = (selector) => document.querySelector(selector)?.dataset.blockStatus || null;
  return {
    path: window.location.pathname,
    readyState: document.readyState,
    sincePageStartMs: Math.round(window.performance.now()),
    blocks: {
      header: status('.header'),
      cart: status('.commerce-cart'),
      checkout: status('.commerce-checkout'),
    },
    checkoutElements: document.querySelector('.commerce-checkout')?.querySelectorAll('*').length || 0,
    graphqlCompleted: graphql.length,
    graphqlFailed: graphql.filter((entry) => entry.responseStatus >= 400).length,
    graphqlSlowestMs: Math.round(Math.max(0, ...graphql.map((entry) => entry.duration))),
    fetchInFlight: window.bombadilFetchProbe.inFlight,
    fetchFailures: window.bombadilFetchProbe.failed.slice(-5),
  };
});
