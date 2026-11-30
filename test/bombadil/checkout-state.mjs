import { extract } from '@antithesishq/bombadil/browser';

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

// Recorded in every checkout trace to explain readiness stalls; not used by properties.
export const loadDiagnostics = extract(({ document, window }) => {
  if (!window.bombadilFetchProbe) {
    // Counts only requests started after the first snapshot of each page.
    const probe = { inFlight: 0, failed: [] };
    const original = window.fetch;
    window.bombadilFetchProbe = probe;
    window.fetch = async (...args) => {
      probe.inFlight += 1;
      try {
        const response = await original.apply(window, args);
        if (!response.ok) probe.failed.push(`HTTP ${response.status}`);
        return response;
      } catch (error) {
        probe.failed.push(String(error?.message || error).slice(0, 120));
        throw error;
      } finally {
        probe.inFlight -= 1;
      }
    };
  }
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
