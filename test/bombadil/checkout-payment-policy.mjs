import { methodCartFields } from './checkout-method-policy.mjs';

export const paymentStages = ['selection', 'shipping', 'country'];

export const paymentCartQuery = `query BombadilPaymentCart($id: String!) {
  cart(cart_id: $id) {
    ${methodCartFields}
    available_payment_methods { code }
    shipping_addresses { country { code } }
  }
}`;

export function paymentTransitionProblems(shown, cart, chosen) {
  if (!Array.isArray(cart?.available_payment_methods)
    || cart.available_payment_methods.some((method) => !method?.code)
    || !('selected_payment_method' in cart)) {
    throw new Error('Independent payment cart read was incomplete.');
  }
  const eligible = cart.available_payment_methods.map((method) => method.code);
  const selected = cart.selected_payment_method?.code || null;
  const differences = [];
  if (shown.paymentMethod !== selected) differences.push('selected payment differs from Commerce');
  if (shown.paymentMethod && !eligible.includes(shown.paymentMethod)) {
    differences.push('selected payment is unavailable');
  }
  if (shown.paymentMethod && !shown.enabledPayments.includes(shown.paymentMethod)) {
    differences.push('selected payment is disabled or hidden');
  }
  if (eligible.includes(chosen)) {
    if (shown.paymentMethod !== chosen) differences.push('eligible payment selection was lost or replaced');
  } else {
    if (shown.paymentMethod) differences.push('unavailable payment was not cleared for a new selection');
    if (shown.orderReady) differences.push('order is enabled without a new eligible payment selection');
  }
  return differences;
}

export function paymentRunProblems(report = {}) {
  const problems = [];
  if (report.error) problems.push(report.error);
  if (report.stage !== 'complete' || report.pending) problems.push('payment scenario incomplete');
  paymentStages.forEach((stage) => {
    const check = report.checks?.[stage];
    if (!check) problems.push(`${stage} check missing`);
    else problems.push(...check.differences.map((difference) => `${stage}: ${difference}`));
  });
  return problems;
}
