import { displayedAmount, serverCart } from './checkout-fuzz-policy.mjs';

export const methodCartFields = `is_virtual
  prices { grand_total { value } }
  selected_payment_method { code }
  shipping_addresses {
    selected_shipping_method { carrier_code method_code amount { value } }
    available_shipping_methods { available carrier_code method_code }
  }`;

export function rejectedMethodCartQuery(customer) {
  return customer
    ? `query BombadilRejectedMethodCart { customerCart { ${methodCartFields} } }`
    : `query BombadilRejectedMethodCart($id: String!) {
      cart(cart_id: $id) { ${methodCartFields} }
    }`;
}

export function captureMethodCheckout(document) {
  const visible = (element) => element && element.getBoundingClientRect().height > 0
    && !element.closest('[hidden], [inert]');
  const shipping = [...document.querySelectorAll('input[name="shipping-method"]')]
    .filter((input) => visible(input.closest('label') || input));
  const payment = [...document.querySelectorAll('input[name="payment-method"]')]
    .filter((input) => visible(input.closest('label') || input));
  const total = document.querySelector('.cart-order-summary__total');
  const price = document.querySelector('.checkout-estimate-shipping__price');
  return {
    shippingMethods: shipping.map((input) => input.value),
    shippingMethod: shipping.find((input) => input.checked)?.value ?? null,
    paymentMethod: payment.find((input) => input.checked)?.value ?? null,
    total: visible(total) ? displayedAmount(total.textContent) : null,
    shipping: visible(price) ? displayedAmount(price.textContent) : null,
  };
}

export function compareRejectedMethodCheckout(shown, cart) {
  if (typeof cart?.is_virtual !== 'boolean'
    || !Number.isFinite(cart.prices?.grand_total?.value)
    || !('selected_payment_method' in cart)
    || !Array.isArray(cart.shipping_addresses)
    || cart.shipping_addresses.some((address) => !('selected_shipping_method' in address)
      || !Array.isArray(address.available_shipping_methods))) {
    throw new Error('Independent method cart read was incomplete.');
  }
  const server = { ...serverCart({ data: { cart } }), availableShippingMethods: [] };
  const differences = [];
  if (!cart.is_virtual) {
    const available = [...new Set(cart.shipping_addresses.flatMap((address) => (
      address.available_shipping_methods.filter((method) => method.available)
        .map((method) => `${method.carrier_code} - ${method.method_code}`)
    )))].sort();
    server.availableShippingMethods = available;
    if (JSON.stringify([...new Set(shown.shippingMethods)].sort()) !== JSON.stringify(available)) {
      differences.push('shipping methods offered');
    }
    if (shown.shippingMethod !== (server.shipping?.code ?? null)) {
      differences.push('selected shipping method');
    }
    if (shown.shippingMethod && !available.includes(shown.shippingMethod)) {
      differences.push('selected shipping method unavailable');
    }
    if (typeof server.shipping?.amount === 'number'
      && (shown.shipping === null || Math.abs(shown.shipping - server.shipping.amount) >= 0.005)) {
      differences.push('shipping amount');
    }
  }
  if (shown.paymentMethod !== server.payment) differences.push('selected payment method');
  if (shown.total === null || Math.abs(shown.total - server.grandTotal) >= 0.005) {
    differences.push('grand total');
  }
  return { differences, server };
}
