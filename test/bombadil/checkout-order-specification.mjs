import { actions, registerCustomAction } from '@antithesishq/bombadil/browser';
import { checkoutState } from './checkout-state.mjs';
import { canSubmitTestOrder } from './checkout-policy.mjs';

export * from './checkout-specification.mjs';

const submit = registerCustomAction('placeOneOfflineTestOrder', async (document, window) => {
  if (window.location.pathname !== '/checkout'
    || window.sessionStorage.getItem('bombadil-order-attempted')) return;
  const moduleUrl = new URL('/scripts/__dropins__/storefront-checkout/api.js', window.location.origin).href;
  const { getCart } = await import(moduleUrl);
  const cart = await getCart();
  const terms = [...document.querySelectorAll('.checkout__terms-and-conditions input[type="checkbox"]')];
  const state = {
    path: window.location.pathname,
    attempted: Boolean(window.sessionStorage.getItem('bombadil-order-attempted')),
    prepared: Boolean(window.sessionStorage.getItem('bombadil-checkout-prepared')),
    preparedAge: Date.now() - Number(window.sessionStorage.getItem('bombadil-checkout-prepared')),
    termsAccepted: terms.every((term) => term.checked),
    offlinePayment: Boolean(document.querySelector('input[name="payment-method"][value="checkmo"]:checked')),
    shippingSelected: Boolean(document.querySelector('input[name="shipping-method"]:checked')),
  };
  if (!canSubmitTestOrder(state, cart)) return;
  const button = document.querySelector('.checkout-place-order__button');
  if (!button || button.disabled) return;
  window.sessionStorage.setItem('bombadil-order-attempted', String(Date.now()));
  button.click();
});

export const testOrderPlacement = actions(() => {
  const state = checkoutState.current;
  return state.path === '/checkout' && state.prepared && state.preparedAge >= 12000
    && state.termsAccepted && state.offlinePayment && state.shippingSelected
    && !state.attempted && !state.orderNumber ? [submit()] : [];
});
