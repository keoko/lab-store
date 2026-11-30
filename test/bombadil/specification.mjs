import { always, eventually, now } from '@antithesishq/bombadil';
import {
  actions, extract, getFingerprint, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import {
  back, forward, reload, scroll, waitOnce,
} from '@antithesishq/bombadil/browser/defaults/actions';
import {
  cartIsConsistent, isAllowedUrl, productPaths, searchCases,
} from './policy.mjs';
import { filterConsoleErrors } from './console-policy.mjs';

export {
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from '@antithesishq/bombadil/browser/defaults/properties';

const unexpectedConsoleErrors = extract((snapshot) => filterConsoleErrors(snapshot.console));

export const noConsoleErrors = always(() => unexpectedConsoleErrors.current.length === 0);

const state = extract(({ document, window }) => {
  const url = new URL(window.location.href);
  let cart = null;
  let malformedCache = false;
  try {
    cart = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
  } catch {
    malformedCache = true;
  }
  const block = document.querySelector(
    'main .product-list-page, main .product-details, main .commerce-cart',
  );
  let ready = false;
  if (url.pathname === '/search') {
    ready = Boolean(document.querySelector('.search__result-info')?.textContent.trim());
  } else if (url.pathname.startsWith('/products/')) {
    ready = Boolean(document.querySelector('.product-details__header h1')?.textContent.trim());
  } else if (url.pathname === '/cart') {
    ready = Boolean(document.querySelector('.cart__list')?.textContent.trim());
  }
  const badge = document.querySelector('.nav-cart-button');
  // A hidden badge (for example on /checkout) is not visible to shoppers.
  const badgeVisible = badge && window.getComputedStyle(badge).display !== 'none';
  return {
    url: url.href,
    allowed: isAllowedUrl(url),
    ready: block?.dataset.blockStatus === 'loaded' && ready,
    cart,
    malformedCache,
    badge: badgeVisible ? Number(badge.getAttribute('data-count') || 0) : null,
    elapsed: window.performance.now(),
  };
});

const controls = extract(({ document }) => {
  const selectors = [
    '.nav-cart-button',
    '.product-list-page .search__view-facets button',
    '.product-list-page .search__pagination button',
    '.product-list-page .search__facets input[type="checkbox"]',
    '.product-details .product-details__gallery button',
  ];
  return [...document.querySelectorAll(selectors.join(','))]
    .filter((element) => !element.disabled && element.getAttribute('aria-disabled') !== 'true'
      && !element.closest('[hidden], [inert], form'))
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

const visit = registerCustomAction('visitPilotPage', async (_document, window, path) => {
  const target = new URL(path, window.location.origin);
  if (target.origin !== window.location.origin || !isAllowedUrl(target)) {
    throw new Error('Navigation outside the pilot is forbidden.');
  }
  window.location.assign(target.href);
});

const navigate = actions(() => [
  ...searchCases.map((query) => visit(`/search${query}`)),
  ...productPaths.map((path) => visit(path)),
  visit('/cart'),
]);

const click = actions(() => controls.current.map((control) => ({ Click: control })));

const pause = registerCustomAction('waitForPilotRender', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 250); });
});

const canNavigate = () => state.current.ready || state.current.elapsed > 15000;

export const browsing = weighted([
  [2, navigate.when(canNavigate)],
  [8, click],
  [1, back.when(canNavigate)],
  [1, forward.when(canNavigate)],
  [1, reload.when(canNavigate)],
  [2, scroll],
  [1, waitOnce],
  [8, actions(() => [pause()])],
]);

export const staysWithinPilot = always(() => state.current.allowed);

export const pageBecomesUsable = always(() => {
  const { url } = state.current;
  return eventually(() => state.current.url !== url || state.current.ready).within(15, 'seconds');
});

export const cartCacheIsConsistent = always(() => !state.current.malformedCache).and(
  always(eventually(() => cartIsConsistent(state.current.cart)).within(3, 'seconds')),
);

// After each page load the badge stays empty until the cart refetches (1.4-2.0s
// in a normal browser, up to ~3.3s under Bombadil instrumentation).
export const cartBadgeEventuallyAgrees = always(
  now(() => state.current.cart !== null && state.current.badge !== null).implies(
    eventually(() => state.current.cart === null || state.current.badge === null
      || state.current.badge === state.current.cart.totalQuantity).within(5, 'seconds'),
  ),
);
