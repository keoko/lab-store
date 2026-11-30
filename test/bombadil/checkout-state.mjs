import { extract } from '@antithesishq/bombadil/browser';
import { serverAddresses, serverCart } from './checkout-fuzz-policy.mjs';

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
    prepared: preparedAt > 0,
    preparedAge: preparedAt ? Date.now() - preparedAt : 0,
    attempted: attemptedAt > 0,
    orderNumber: window.sessionStorage.getItem('bombadil-order-number') || '',
    orderCount: Number(window.sessionStorage.getItem('bombadil-order-count') || 0),
    cartReady: document.querySelector('.commerce-cart')?.dataset.blockStatus === 'loaded',
    checkoutReady: Boolean(document.querySelector('#customer-email, .checkout__shipping-form input')),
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

// Installed on the first snapshot of each page, so earlier requests are not observed.
// Backend errors are timestamped on response arrival, before the page can react, and each
// error is marked shown once error UI text newly appears at or after that time.
export function backendProbe(window) {
  if (window.bombadilFetchProbe) return window.bombadilFetchProbe;
  const { document } = window;
  const probe = {
    page: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    inFlight: 0,
    failed: [],
    backendErrors: [],
    lastAddressErrorAt: -1,
    addresses: null,
    lastMethodErrorAt: -1,
    cart: {},
    visibleFeedback: [],
    feedbackAppearedAt: [],
  };
  window.bombadilFetchProbe = probe;
  const record = (at, operation, messages) => {
    if (/address/i.test(operation)) probe.lastAddressErrorAt = Math.max(probe.lastAddressErrorAt, at);
    if (/method/i.test(operation)) probe.lastMethodErrorAt = Math.max(probe.lastMethodErrorAt, at);
    probe.backendErrors.push({
      at,
      operation,
      messages,
      shown: probe.feedbackAppearedAt.some((time) => time >= at),
      superseded: false,
    });
    if (probe.backendErrors.length > 20) probe.backendErrors.shift();
  };
  const original = window.fetch;
  window.fetch = async (...args) => {
    probe.inFlight += 1;
    const graphql = String(args[0]?.url || args[0]).includes('graphql');
    try {
      const response = await original.apply(window, args);
      const at = window.performance.now();
      if (!response.ok) probe.failed.push(`HTTP ${response.status}`);
      if (graphql && !response.ok) record(at, operationName(args), [`HTTP ${response.status}`]);
      if (graphql && response.ok) {
        response.clone().json().then((body) => {
          const addresses = serverAddresses(body);
          if (addresses && (!probe.addresses || probe.addresses.at <= at)) {
            probe.addresses = { at, operation: operationName(args), ...addresses };
          }
          const operation = operationName(args);
          Object.entries(serverCart(body)).forEach(([key, value]) => {
            if (!probe.cart[key] || probe.cart[key].at <= at) probe.cart[key] = { at, value };
          });
          if (!Array.isArray(body?.errors) || !body.errors.length) {
            // A later accepted save of the same operation supersedes earlier rejections.
            probe.backendErrors.forEach((error) => {
              if (error.operation === operation && operation !== 'unknown' && error.at < at) {
                Object.assign(error, { superseded: true });
              }
            });
            return;
          }
          record(at, operation, body.errors
            .map((error) => String(error?.message ?? error).slice(0, 200)));
        }).catch(() => {});
      }
      return response;
    } catch (error) {
      probe.failed.push(String(error?.message || error).slice(0, 120));
      if (graphql) record(window.performance.now(), operationName(args), ['network error']);
      throw error;
    } finally {
      probe.inFlight -= 1;
    }
  };
  const poll = () => {
    const now = window.performance.now();
    const texts = [...new Set([...document.querySelectorAll(feedbackSelector)]
      .filter((element) => element.getBoundingClientRect().height > 0)
      .map((element) => element.textContent.trim())
      .filter(Boolean))];
    if (texts.some((text) => !probe.visibleFeedback.includes(text))) {
      probe.feedbackAppearedAt.push(now);
      if (probe.feedbackAppearedAt.length > 20) probe.feedbackAppearedAt.shift();
      probe.backendErrors.forEach((error) => {
        if (error.at <= now) Object.assign(error, { shown: true });
      });
    }
    probe.visibleFeedback = texts;
  };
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
