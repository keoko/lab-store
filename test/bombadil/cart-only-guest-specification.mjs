import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';

export * from './cart-only-specification.mjs';
export { guestCartMutations } from './cart-specification.mjs';

const needsSeed = extract(({ document, window }) => (
  window.location.pathname === '/cart'
  && document.querySelector('.commerce-cart')?.dataset.blockStatus === 'loaded'
  && window.sessionStorage.getItem('bombadil-cart-seeded') !== 'true'
));

const seed = registerCustomAction('seedGuestCartOnce', async (_document, window) => {
  if (window.location.pathname !== '/cart') throw new Error('Cart setup requires /cart.');
  if (window.sessionStorage.getItem('bombadil-cart-seeded') === 'true') return;
  window.sessionStorage.setItem('bombadil-cart-seeded', 'true');
  const cached = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
  if (cached?.totalQuantity > 0) return;
  const moduleUrl = new URL('/scripts/__dropins__/storefront-cart/api.js', window.location.origin).href;
  const { addProductsToCart } = await import(moduleUrl);
  await addProductsToCart([{ sku: 'ADB150', quantity: 1 }, { sku: 'ADB174', quantity: 1 }]);
});

export const guestCartSetup = actions(() => (needsSeed.current ? [seed()] : []));
