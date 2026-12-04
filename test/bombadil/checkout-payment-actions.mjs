import { extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { backendProbe } from './checkout-state.mjs';
import { captureMethodCheckout } from './checkout-method-policy.mjs';
import { paymentCartQuery, paymentTransitionProblems } from './checkout-payment-policy.mjs';
import { offlinePayments } from './checkout-race-actions.mjs';

const key = 'bombadil-payment';
const read = (window) => JSON.parse(window.sessionStorage.getItem(key)
  || '{"stage":"selection","checks":{}}');
const save = (window, update) => {
  window.sessionStorage.setItem(key, JSON.stringify({ ...read(window), ...update }));
};
const wait = (window, ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
const visible = (element) => Boolean(element && element.getBoundingClientRect().height > 0
  && !element.closest('[hidden], [inert]'));
const enabled = (input) => !input.disabled && !input.matches(':disabled')
  && visible(input.closest('label') || input);
const cookie = (document, name) => document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`))?.[1];
const shippingCode = (cart) => {
  const method = cart?.shipping_addresses?.[0]?.selected_shipping_method;
  return method ? `${method.carrier_code} - ${method.method_code}` : null;
};

function capture(document) {
  const order = document.querySelector('.checkout-place-order__button');
  return {
    ...captureMethodCheckout(document),
    enabledPayments: [...document.querySelectorAll('input[name="payment-method"]')]
      .filter(enabled).map((input) => input.value),
    orderReady: Boolean(visible(order) && !order.disabled
      && order.getAttribute('aria-disabled') !== 'true'),
  };
}

async function settledRead(document, window, predicate) {
  const probe = backendProbe(window);
  const { fetchGraphQl } = await import(
    `${window.location.origin}/scripts/__dropins__/storefront-checkout/api.js`
  );
  const controller = new window.AbortController();
  let timer;
  const check = async () => {
    const deadline = window.performance.now() + 15000;
    while (!controller.signal.aborted && window.performance.now() < deadline) {
      if (probe.inFlight || window.performance.now() - probe.lastInputAt < 2000
        || window.performance.now() - probe.lastResponseAt < 1000) {
        // eslint-disable-next-line no-await-in-loop
        await wait(window, 100);
      } else {
        const id = cookie(document, 'DROPIN__CART__CART-ID');
        if (!id || cookie(document, 'auth_dropin_user_token')) {
          throw new Error('Payment scenario requires the synthetic guest cart.');
        }
        const inputAt = probe.lastInputAt;
        const responseAt = probe.lastResponseAt;
        // The named read bypasses probe bookkeeping and never updates the drop-in cache.
        // eslint-disable-next-line no-await-in-loop
        const body = await fetchGraphQl(paymentCartQuery, {
          method: 'POST',
          cache: 'no-store',
          signal: controller.signal,
          variables: { id: decodeURIComponent(id) },
        });
        if (controller.signal.aborted) return null;
        if (body.errors?.length) throw new Error('Independent payment cart read failed.');
        if (!probe.inFlight && inputAt === probe.lastInputAt && responseAt === probe.lastResponseAt
          && id === cookie(document, 'DROPIN__CART__CART-ID')
          && !cookie(document, 'auth_dropin_user_token')) {
          const cart = body.data?.cart;
          if (!Array.isArray(cart?.available_payment_methods)
            || !Array.isArray(cart.shipping_addresses)
            || !('selected_payment_method' in cart)) {
            throw new Error('Independent payment cart read was incomplete.');
          }
          const shown = capture(document);
          if (predicate(cart, shown)) return { cart, shown };
        }
        // eslint-disable-next-line no-await-in-loop
        await wait(window, 200);
      }
    }
    throw new Error('Payment transition did not converge within 15 seconds.');
  };
  try {
    return await Promise.race([check(), new Promise((_resolve, reject) => {
      timer = window.setTimeout(() => {
        controller.abort();
        reject(new Error('Independent payment cart read timed out after 15 seconds.'));
      }, 15000);
    })]);
  } finally {
    window.clearTimeout(timer);
    controller.abort();
  }
}

export const paymentReport = extract(({ window }) => {
  const probe = backendProbe(window);
  probe.blockOrders = true;
  return { ...read(window), observedCart: probe.cart };
});

export const advancePayment = registerCustomAction('exercisePaymentTransitions', async (document, window) => {
  const report = read(window);
  const { stage } = report;
  const probe = backendProbe(window);
  if (window.location.pathname !== '/checkout' || report.pending || report.error
    || stage === 'complete' || probe.blockOrders !== true || window.fetch !== probe.fetch) return;
  save(window, { pending: stage });
  const run = async () => {
    let { chosen } = report;
    let target;
    const before = await settledRead(document, window, () => true);
    if (stage === 'selection') {
      const inputs = [...document.querySelectorAll('input[name="payment-method"]')].filter(enabled);
      const allowed = before.cart.available_payment_methods.map((method) => method.code);
      // Purchase Order requires a reference before syncing; this scenario uses auto-saving methods.
      const autoSaving = (input) => offlinePayments.includes(input.value)
        && input.value !== 'purchaseorder';
      const option = inputs.find((input) => autoSaving(input)
        && allowed.includes(input.value) && !input.checked)
        || inputs.find((input) => autoSaving(input) && allowed.includes(input.value));
      if (!option) throw new Error('No eligible offline payment option available.');
      chosen = option.value;
      save(window, { chosen });
      if (!option.checked) option.click();
    } else if (stage === 'shipping') {
      const offered = before.cart.shipping_addresses.flatMap((address) => (
        address.available_shipping_methods.filter((method) => method.available)
          .map((method) => `${method.carrier_code} - ${method.method_code}`)
      ));
      const option = [...document.querySelectorAll('input[name="shipping-method"]')]
        .find((input) => enabled(input) && !input.checked && offered.includes(input.value)
          && input.value !== shippingCode(before.cart));
      if (!option) throw new Error('Second shipping method unavailable; transition not covered.');
      target = option.value;
      option.click();
    } else if (stage === 'country') {
      const select = document.getElementById('shipping_country_code');
      if (!select || !enabled(select) || select.value === 'MG'
        || before.cart.shipping_addresses[0]?.country?.code === 'MG'
        || ![...select.options].some((option) => option.value === 'MG' && !option.disabled)) {
        throw new Error('Madagascar country option unavailable; address transition not covered.');
      }
      target = 'MG';
      select.focus();
      select.value = target;
      ['input', 'change'].forEach((type) => select.dispatchEvent(new window.Event(type, { bubbles: true })));
      select.blur();
    } else {
      throw new Error('Unknown payment transition stage.');
    }
    let last;
    try {
      last = await settledRead(document, window, (cart, shown) => {
        let persisted = cart.selected_payment_method?.code === chosen;
        if (stage === 'shipping') persisted = shippingCode(cart) === target;
        if (stage === 'country') persisted = cart.shipping_addresses[0]?.country?.code === target;
        return persisted && paymentTransitionProblems(shown, cart, chosen).length === 0;
      });
    } catch (error) {
      // Retain a fresh failing comparison, rather than reducing a stale-selection bug to a timeout.
      last = await settledRead(document, window, () => true);
      last.failure = String(error.message || error);
    }
    const differences = paymentTransitionProblems(last.shown, last.cart, chosen);
    if (stage === 'selection' && last.cart.selected_payment_method?.code !== chosen) {
      differences.push('initial payment selection did not persist');
    }
    if (stage === 'shipping' && shippingCode(last.cart) !== target) {
      differences.push('shipping change did not persist');
    }
    if (stage === 'country' && last.cart.shipping_addresses[0]?.country?.code !== target) {
      differences.push('country change did not persist');
    }
    if (last.failure && !differences.length) differences.push(last.failure);
    const next = { selection: 'shipping', shipping: 'country', country: 'complete' }[stage];
    save(window, {
      stage: next,
      pending: null,
      checks: {
        ...read(window).checks,
        [stage]: {
          differences, chosen, target, before: before.cart, cart: last.cart, shown: last.shown,
        },
      },
    });
  };
  run().catch((error) => save(window, { pending: null, error: String(error.message || error) }));
});
