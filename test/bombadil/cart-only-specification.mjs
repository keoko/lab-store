import { always } from '@antithesishq/bombadil';
import {
  actions, extract, getFingerprint, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { reload, scroll } from '@antithesishq/bombadil/browser/defaults/actions';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  pageBecomesUsable,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
} from './specification.mjs';

const path = extract(({ window }) => window.location.pathname);
export const staysOnCart = always(() => path.current === '/cart');

const cartButton = extract(({ document }) => {
  const element = document.querySelector('.nav-cart-button');
  if (!element || element.disabled || element.closest('[hidden], [inert], form')) return [];
  const rect = element.getBoundingClientRect();
  const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  const hit = document.elementFromPoint(point.x, point.y);
  return rect.width > 0 && rect.height > 0 && hit && element.contains(hit)
    ? [{ Click: { fingerprint: getFingerprint(element), point } }]
    : [];
});

const pause = registerCustomAction('waitForCartRender', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 250); });
});

export const cartBrowsing = weighted([
  [3, actions(() => cartButton.current)],
  [1, reload],
  [2, scroll],
  [8, actions(() => [pause()])],
]);
