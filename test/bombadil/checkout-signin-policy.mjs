import { methodCartFields } from './checkout-method-policy.mjs';
import { compareMergedCart, signOutCartFields } from './signout-cart-policy.mjs';

export function signInCartQuery(customer) {
  const fields = `${signOutCartFields}\n${methodCartFields}`;
  return customer
    ? `query BombadilSignInCart {
      customer { email addresses { id } }
      customerCart { ${fields} }
    }`
    : `query BombadilSignInCart($id: String!) { cart(cart_id: $id) { ${fields} } }`;
}

export function guestCheckoutProblems(before, after) {
  const problems = [];
  if (after.signedIn) problems.push('guest became authenticated');
  if (after.path !== '/checkout' || !after.guestEmailVisible) problems.push('guest checkout unavailable');
  if (before.cartId !== after.cartId) problems.push('guest cart identity changed');
  if (JSON.stringify(before.inputs) !== JSON.stringify(after.inputs)) problems.push('guest inputs changed');
  if (compareMergedCart({}, before.quantities, after.quantities).length) problems.push('guest cart changed');
  return problems;
}

export function signInRunProblems(report = {}) {
  const problems = report.error ? [report.error] : [];
  ['cancel', 'rejected', 'success'].forEach((kind) => {
    const check = report.checks?.[kind];
    if (!check) problems.push(`${kind} check incomplete`);
    else problems.push(...check.differences.map((problem) => `${kind}: ${problem}`));
  });
  if (report.pending || report.stage !== 'complete') problems.push('sign-in scenario incomplete');
  return problems;
}
