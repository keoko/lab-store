import { registerCustomAction } from '@antithesishq/bombadil/browser';
import {
  captureCheckoutForm, emailRaceDelays, fieldValues, methodRadioNames,
} from './checkout-fuzz-policy.mjs';

export function applyEdit(document, window, id, value) {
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

export const offlinePayments = ['checkmo', 'banktransfer', 'cashondelivery', 'purchaseorder', 'free'];

export function safePlaceOrderButton(document, window) {
  const probe = window.bombadilFetchProbe;
  const button = document.querySelector('.checkout-place-order__button');
  const safe = window.location.pathname === '/checkout' && probe?.blockOrders === true
    && typeof probe.fetch === 'function' && window.fetch === probe.fetch
    && offlinePayments.includes(document.querySelector('input[name="payment-method"]:checked')?.value)
    && button && button.type === 'button' && !button.form && !button.disabled;
  return safe ? button : null;
}

export const checkoutRaceValues = {
  shipping_street: ['100 Test Street', '101 Test Street'],
  shipping_city: ['Austin', 'Bombadil'],
  billing_street: ['100 Test Street', '101 Test Street'],
  billing_city: ['Austin', 'Bombadil'],
};

export const checkoutThenPlaceOrder = registerCustomAction(
  'fuzzCheckoutThenPlaceOrder',
  async (document, window, kind, id, value, delay) => {
    if (!emailRaceDelays.includes(delay) || !safePlaceOrderButton(document, window)) return;
    if (kind === 'address') {
      if (!checkoutRaceValues[id]?.includes(value)
        || document.getElementById(id)?.value === value
        || !applyEdit(document, window, id, value)) return;
    } else if (kind === 'method' && methodRadioNames.includes(id)) {
      const input = [...document.querySelectorAll(`input[name="${id}"]`)]
        .find((candidate) => candidate.value === value);
      if (!input || input.disabled || input.checked
        || (id === 'payment-method' && !offlinePayments.includes(value))) return;
      input.click();
    } else return;
    const sleep = (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
    if (delay) await sleep(delay);
    const button = safePlaceOrderButton(document, window);
    if (!button) return;
    const probe = window.bombadilFetchProbe;
    const before = probe.blockedOrderCount;
    probe.orderIntent = {
      kind,
      form: captureCheckoutForm(document),
      shippingMethod: document.querySelector('input[name="shipping-method"]:checked')?.value ?? null,
      paymentMethod: document.querySelector('input[name="payment-method"]:checked')?.value ?? null,
    };
    const clickedAt = window.performance.now();
    button.click();
    try {
      while (window.performance.now() - clickedAt < 10000) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(100);
        if (probe.blockedOrderCount > before) return;
        const current = document.querySelector('.checkout-place-order__button');
        if (window.performance.now() - clickedAt >= 1000 && probe.inFlight === 0
          && current && !current.disabled) return;
      }
    } finally {
      probe.orderIntent = null;
    }
  },
);
