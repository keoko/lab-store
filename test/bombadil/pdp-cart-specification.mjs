import { always, eventually, now } from '@antithesishq/bombadil';
import {
  actions, extract, getFingerprint, registerCustomAction, weighted,
} from '@antithesishq/bombadil/browser';
import { reload } from '@antithesishq/bombadil/browser/defaults/actions';
import { isAllowedUrl } from './policy.mjs';
import {
  captureShownSelection, compareAddToShown, compareCacheToBackend, faultKinds,
  isOutOfStockSelection, pdpCartQuery, pdpProduct,
} from './pdp-cart-policy.mjs';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
} from './specification.mjs';

const reportKey = 'bombadil-pdp-cart';
const faultParam = 'bombadil-faults';

const pdp = extract(({ document, window }) => {
  const block = document.querySelector('main .product-details');
  const ready = block?.dataset.blockStatus === 'loaded'
    && Boolean(document.querySelector('.product-details__header h1')?.textContent.trim())
    && document.querySelectorAll('.product-details__options select').length > 0;
  return {
    url: window.location.href,
    allowed: isAllowedUrl(new URL(window.location.href), 'pdp'),
    ready,
    shown: ready ? captureShownSelection(document) : null,
    // Enabled choices a shopper can pick, including clearing back to the placeholder.
    choices: ready ? [...document.querySelectorAll('.product-details__options select')]
      .flatMap((select) => [...select.options]
        .filter((option) => !option.disabled && !option.selected)
        .map((option) => [select.name, option.value])) : [],
    links: ready ? [...document.querySelectorAll('.product-details__options select')]
      .map((select) => [...select.options].filter((option) => option.value)
        .map((option) => option.value)) : [],
    quantityFocused: document.activeElement?.matches('.product-details__quantity input') ?? false,
    // run.mjs --faults adds this to the start URL; variant links and reloads keep it.
    faults: new URL(window.location.href).searchParams.has(faultParam),
    elapsed: window.performance.now(),
  };
});

// Named for run.mjs, which reads the last snapshot from the trace.
const pdpCartChecks = extract(({ window }) => JSON.parse(
  window.sessionStorage.getItem('bombadil-pdp-cart') || '{}',
));

export const addToCartMatchesShownSelection = always(() => !pdpCartChecks.current.failure);

export const addToCartCheckCompletes = always(now(() => Boolean(pdpCartChecks.current.pending))
  .implies(eventually(() => !pdpCartChecks.current.pending).within(30, 'seconds')));

// After each checked add, the cart drop-in cache (which drives the badge and mini cart) must
// match the fresh backend cart within 5 seconds.
export const cartCacheMatchesBackendAfterAdd = always(() => !pdpCartChecks.current.cacheFailure);

export const outOfStockSelectionCannotBeAdded = always(() => {
  const { shown } = pdp.current;
  return !shown || !isOutOfStockSelection(shown.options) || shown.buttonDisabled;
});

export const staysOnProductPage = always(() => pdp.current.allowed);

export const productPageBecomesUsable = always(() => {
  const { url } = pdp.current;
  return eventually(() => pdp.current.url !== url || pdp.current.ready).within(15, 'seconds');
});

const choose = registerCustomAction('chooseProductOption', async (document, window, name, value) => {
  const select = document.querySelector(`.product-details__options select[name="${name}"]`);
  const option = select && [...select.options].find((candidate) => candidate.value === value);
  if (!option || option.disabled) return;
  select.value = value;
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  await new Promise((resolve) => { window.setTimeout(resolve, 300); });
});

// Selects the quantity text so the next TypeText action replaces it with real key events.
const focusQuantity = registerCustomAction('focusProductQuantity', async (document) => {
  const input = document.querySelector('.product-details__quantity input');
  input?.focus();
  input?.select();
});

// Opens a shared variant link, which is the only way a shopper reaches an unavailable pair.
const openVariant = registerCustomAction('openVariantLink', async (_document, window, uids) => {
  const target = new URL(pdpProduct.path, window.location.origin);
  target.searchParams.set('optionsUIDs', uids.join(','));
  if (new URL(window.location.href).searchParams.has(faultParam)) {
    target.searchParams.set(faultParam, '1');
  }
  window.location.assign(target.href);
});

// Reads the backend cart before and after one Add to Cart click and compares the change with
// the selection shown at the click, then waits for the cart drop-in cache to match the backend.
// Bombadil may abandon a slow custom action, so the check runs in the page under a
// sessionStorage lock and the action returns at once. `fault` ('none' or one of faultKinds)
// is injected into this click's addProductsToCart request only.
const addToCart = registerCustomAction('addShownSelectionToCart', async (document, window, fault) => {
  const read = () => JSON.parse(window.sessionStorage.getItem(reportKey) || '{}');
  const write = (report) => window.sessionStorage.setItem(reportKey, JSON.stringify(report));
  const started = read();
  if (started.pending) return;
  write({ ...started, pending: Date.now() });
  const pause = (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
  const originalFetch = window.fetch;
  let injected = null;
  const injectFault = () => {
    if (!fault || fault === 'none') return;
    window.fetch = async (input, init) => {
      const body = typeof init?.body === 'string' ? init.body : '';
      if (!/addProductsToCart/.test(body)) return originalFetch.call(window, input, init);
      window.fetch = originalFetch;
      injected = fault;
      if (fault === 'delay') {
        await pause(3000);
        return originalFetch.call(window, input, init);
      }
      if (fault === 'fail') {
        return new window.Response('{"errors":[{"message":"Bombadil injected HTTP 500"}]}', {
          status: 500, headers: { 'content-type': 'application/json' },
        });
      }
      if (fault === 'lostResponse') await originalFetch.call(window, input, init);
      throw new TypeError('Failed to fetch');
    };
  };
  const check = async () => {
    const { fetchGraphQl } = await import(
      `${window.location.origin}/scripts/__dropins__/storefront-cart/api.js`
    );
    const fetchCart = async () => {
      const id = document.cookie.match(/(?:^|;\s*)DROPIN__CART__CART-ID=([^;]+)/)?.[1];
      if (!id) return null;
      const response = await fetchGraphQl(pdpCartQuery, {
        method: 'POST', cache: 'no-store', variables: { id: decodeURIComponent(id) },
      });
      if (response.errors?.length || !response.data?.cart) throw new Error('Fresh cart read failed.');
      return response.data.cart;
    };
    const before = await fetchCart();
    const alertBox = document.querySelector('.product-details__alert');
    const status = document.querySelector('.product-details__add-to-cart-status');
    let alert = null;
    const observer = new window.MutationObserver(() => {
      alert = alertBox.textContent.trim() || alert;
    });
    observer.observe(alertBox, { childList: true, subtree: true, characterData: true });
    const shown = captureShownSelection(document);
    const button = document.querySelector('.product-details__buttons__add-to-cart button');
    // A pointer click moves focus first, which commits a quantity still being edited.
    button?.focus();
    injectFault();
    button?.click();
    const deadline = Date.now() + 20000;
    await pause(300);
    while (status.textContent.trim() && Date.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      await pause(200);
    }
    await pause(500);
    observer.disconnect();
    window.fetch = originalFetch;
    const after = await fetchCart();
    const differences = compareAddToShown(shown, before, after, { alert, fault: injected });
    let cacheDifferences = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      cacheDifferences = compareCacheToBackend(
        JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null'),
        after,
      );
      if (!cacheDifferences.length) break;
      // eslint-disable-next-line no-await-in-loop
      await pause(500);
    }
    const report = read();
    report.checks = (report.checks || 0) + 1;
    report.cartTotal = after?.total_quantity ?? 0;
    if (shown.buttonDisabled) report.disabled = (report.disabled || 0) + 1;
    else if (alert) report.rejected = (report.rejected || 0) + 1;
    else report.added = (report.added || 0) + 1;
    if (injected) {
      report.faults = { ...report.faults, [injected]: (report.faults?.[injected] || 0) + 1 };
    }
    report.last = {
      shown, alert, fault: injected, differences, cacheDifferences,
    };
    if (differences.length && !report.failure) {
      report.failure = {
        shown, alert, fault: injected, differences, before, after,
      };
    }
    if (cacheDifferences.length && !report.cacheFailure) {
      report.cacheFailure = {
        shown,
        alert,
        fault: injected,
        differences: cacheDifferences,
        after,
        cache: JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null'),
      };
    }
    delete report.pending;
    write(report);
  };
  check().catch((error) => {
    window.fetch = originalFetch;
    const report = read();
    report.inconclusive = (report.inconclusive || 0) + 1;
    report.lastError = error.message;
    delete report.pending;
    write(report);
  });
  await pause(200);
});

// The sandbox caps a guest cart at 3 items, so without this every add after the third is a
// rejected add. Removes every line through the cart drop-in, as the cart page does.
const emptyCart = registerCustomAction('emptyCartNearCap', async (document, window) => {
  const read = () => JSON.parse(window.sessionStorage.getItem(reportKey) || '{}');
  const write = (report) => window.sessionStorage.setItem(reportKey, JSON.stringify(report));
  const started = read();
  if (started.pending) return;
  write({ ...started, pending: Date.now() });
  const empty = async () => {
    const { fetchGraphQl, updateProductsFromCart } = await import(
      `${window.location.origin}/scripts/__dropins__/storefront-cart/api.js`
    );
    const id = document.cookie.match(/(?:^|;\s*)DROPIN__CART__CART-ID=([^;]+)/)?.[1];
    const fetchCart = async () => {
      const response = await fetchGraphQl(pdpCartQuery, {
        method: 'POST', cache: 'no-store', variables: { id: decodeURIComponent(id) },
      });
      if (response.errors?.length || !response.data?.cart) throw new Error('Fresh cart read failed.');
      return response.data.cart;
    };
    const lines = id ? (await fetchCart()).itemsV2.items : [];
    if (lines.length) {
      await updateProductsFromCart(lines.map((line) => ({ uid: line.uid, quantity: 0 })));
    }
    const after = id ? await fetchCart() : null;
    const report = read();
    report.emptied = (report.emptied || 0) + 1;
    report.cartTotal = after?.total_quantity ?? 0;
    if (report.cartTotal) report.lastError = 'Cart still has items after emptying it.';
    delete report.pending;
    write(report);
  };
  empty().catch((error) => {
    const report = read();
    report.lastError = error.message;
    delete report.pending;
    write(report);
  });
  await new Promise((resolve) => { window.setTimeout(resolve, 200); });
});

const wait = registerCustomAction('waitForAddToCartCheck', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 500); });
});

const quantityControls = extract(({ document }) => [
  ...document.querySelectorAll('.product-details__quantity button'),
].filter((button) => !button.disabled).flatMap((element) => {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 ? [{
    fingerprint: getFingerprint(element),
    point: { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
  }] : [];
}));

const idle = () => pdp.current.ready && !pdpCartChecks.current.pending;
const canNavigate = () => !pdpCartChecks.current.pending
  && (pdp.current.ready || pdp.current.elapsed > 15000);

const optionChoices = () => pdp.current.choices.map(([name, value]) => choose(name, value));

export const productPageExploration = weighted([
  [6, actions(() => (idle() ? optionChoices() : []))],
  [2, actions(() => (idle() && !pdp.current.quantityFocused ? [focusQuantity()] : []))],
  [4, actions(() => (idle() && pdp.current.quantityFocused
    ? [{ TypeText: { text: { Regexp: '[1-3]' } } }, { PressKey: { code: 9 } }]
    : []))],
  [2, actions(() => (idle() ? quantityControls.current.map((Click) => ({ Click })) : []))],
  [5, actions(() => (idle() ? [addToCart('none')] : []))],
  [3, actions(() => (idle() && pdp.current.faults
    ? faultKinds.map((fault) => addToCart(fault)) : []))],
  [1, actions(() => {
    if (!canNavigate() || pdp.current.links.length !== 2) return [];
    const [first, second] = pdp.current.links;
    return first.flatMap((a) => second.map((b) => openVariant([a, b])));
  })],
  [6, actions(() => (idle() && pdpCartChecks.current.cartTotal >= 2 ? [emptyCart()] : []))],
  [1, reload.when(canNavigate)],
  [2, actions(() => (pdpCartChecks.current.pending || !pdp.current.ready ? [wait()] : []))],
]);
