import { compareRejectedMethodCheckout, methodCartFields } from './checkout-method-policy.mjs';

export const couponStages = ['apply', 'remove', 'reject'];

export function assertCouponSandboxEndpoint(expected, runtime) {
  if (!expected || new URL(expected).hostname !== 'na1-sandbox.api.commerce.adobe.com'
    || runtime !== expected) {
    throw new Error('Coupon setup refused: runtime Commerce endpoint differs from the configured sandbox.');
  }
}

export const couponCartQuery = `query BombadilCouponCart($id: String!) {
  cart(cart_id: $id) {
    ${methodCartFields}
    available_payment_methods { code }
    applied_coupons { code }
    prices { discounts { amount { value } } }
  }
}`;

export function couponCartSnapshot(cart) {
  if (!cart || !('applied_coupons' in cart) || !('discounts' in (cart.prices || {}))
    || (cart.applied_coupons !== null && !Array.isArray(cart.applied_coupons))
    || (cart.prices.discounts !== null && !Array.isArray(cart.prices.discounts))
    || cart.applied_coupons?.some((coupon) => typeof coupon?.code !== 'string')
    || cart.prices.discounts?.some((discount) => !Number.isFinite(discount?.amount?.value))
    || !Array.isArray(cart.available_payment_methods)) {
    throw new Error('Independent coupon cart read was incomplete.');
  }
  const methods = cart.shipping_addresses?.map((address) => address.selected_shipping_method);
  return {
    coupons: (cart.applied_coupons || []).map((coupon) => coupon.code).sort(),
    discount: (cart.prices.discounts || []).reduce((total, discount) => (
      total + discount.amount.value
    ), 0),
    total: cart.prices.grand_total?.value,
    payment: cart.selected_payment_method?.code ?? null,
    shipping: methods?.map((method) => (method ? {
      code: `${method.carrier_code} - ${method.method_code}`, amount: method.amount?.value,
    } : null)),
  };
}

export function couponCheckoutProblems(shown, cart, before) {
  const snapshot = couponCartSnapshot(cart);
  const { differences } = compareRejectedMethodCheckout(shown, cart);
  if (JSON.stringify([...shown.coupons].sort()) !== JSON.stringify(snapshot.coupons)) {
    differences.push('displayed coupon codes');
  }
  if (shown.discounts.some((amount) => amount === null)
    || Math.abs(shown.discounts.reduce((sum, amount) => sum + amount, 0)
      + snapshot.discount) >= 0.005) differences.push('displayed discount');
  if (before) {
    const previous = couponCartSnapshot(before);
    if (cart.available_payment_methods.some((method) => method.code === previous.payment)
      && snapshot.payment !== previous.payment) differences.push('eligible payment selection lost');
    previous.shipping?.forEach((method, index) => {
      if (method && cart.shipping_addresses[index]?.available_shipping_methods.some((option) => (
        option.available && `${option.carrier_code} - ${option.method_code}` === method.code
      )) && snapshot.shipping[index]?.code !== method.code) {
        differences.push('eligible shipping selection lost');
      }
    });
  }
  return differences;
}

export function couponRunProblems(report = {}) {
  const problems = [];
  if (report.error) problems.push(report.error);
  if (report.stage !== 'complete' || report.pending) problems.push('coupon scenario incomplete');
  couponStages.forEach((stage) => {
    const check = report.checks?.[stage];
    if (!check) problems.push(`${stage} check missing`);
    else problems.push(...check.differences.map((difference) => `${stage}: ${difference}`));
  });
  if (report.checks?.reject && !report.checks.reject.rejectionObserved) {
    problems.push('no rejected coupon response observed');
  }
  if (report.checks?.reject && !report.checks.reject.feedback) problems.push('coupon rejection hidden');
  return problems;
}
