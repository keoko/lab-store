import {
  actions, extract, getFingerprint, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';

export * from './specification.mjs';

const canViewCart = extract(({ window }) => {
  try {
    const cart = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
    return window.location.pathname.startsWith('/products/') && cart?.totalQuantity > 0;
  } catch {
    return false;
  }
});

const viewCart = registerCustomAction('viewGuestCart', async (_document, window) => {
  window.location.assign('/cart');
});

const controls = extract(({ document, window }) => {
  let quantity = 0;
  try {
    quantity = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null')
      ?.totalQuantity || 0;
  } catch {
    return [];
  }
  const selectors = [
    '.product-details__buttons__add-to-cart button',
    '.commerce-cart .dropin-cart-item__remove',
    '.commerce-cart .dropin-incrementer__decrease-button',
    '.commerce-cart .dropin-incrementer__increase-button',
  ];
  return [...document.querySelectorAll(selectors.join(','))]
    .filter((element) => {
      if (element.disabled || element.getAttribute('aria-disabled') === 'true'
        || element.closest('[hidden], [inert], form')) return false;
      const value = Number(element.closest('.dropin-incrementer')
        ?.querySelector('input')?.value || 1);
      if (element.matches('.dropin-incrementer__increase-button')) return value < 3;
      if (element.matches('.dropin-incrementer__decrease-button')) return value > 1;
      return !element.closest('.product-details__buttons__add-to-cart') || quantity < 6;
    })
    .flatMap((element) => {
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      return rect.width > 0 && rect.height > 0 && hit && element.contains(hit)
        ? [{
          fingerprint: getFingerprint(element),
          point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        }]
        : [];
    });
});

export const guestCartMutations = weighted([
  [10, actions(() => controls.current.map((control) => ({ Click: control })))],
  [4, actions(() => (canViewCart.current ? [viewCart()] : []))],
]);
