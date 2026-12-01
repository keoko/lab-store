import { displayedAmount } from './checkout-fuzz-policy.mjs';

// Configurable test product created in the sandbox admin: Color (Red, Blue) x Size (S, M, L),
// $20 each, with BOMBADIL-TEE-Blue-L at quantity 0.
export const pdpProduct = {
  path: '/products/bombadil-test-tee/bombadil-tee',
  sku: 'BOMBADIL-TEE',
  outOfStock: { Color: 'Blue', Size: 'L' },
};

export const pdpCartQuery = `query BombadilPdpCart($id: String!) {
  cart(cart_id: $id) {
    total_quantity
    itemsV2(pageSize: 100) {
      items {
        uid quantity
        product { sku }
        prices { price { value } }
        ... on ConfigurableCartItem {
          configurable_options { option_label value_label }
          configured_variant { sku }
        }
      }
    }
  }
}`;

// What a shopper sees in the configuration area at the moment of the click.
export function captureShownSelection(document) {
  const options = {};
  let unavailable = false;
  document.querySelectorAll('.product-details__options select').forEach((select) => {
    const option = select.selectedOptions[0];
    options[select.getAttribute('aria-label')] = option?.value ? option.textContent.trim() : null;
    if (option?.value && option.disabled) unavailable = true;
  });
  const button = document.querySelector('.product-details__buttons__add-to-cart button');
  return {
    options,
    unavailable,
    quantity: Number(document.querySelector('.product-details__quantity input')?.value),
    price: displayedAmount(document.querySelector('.product-details__price')?.textContent ?? null),
    buttonDisabled: !button || button.disabled,
  };
}

export function isOutOfStockSelection(options) {
  return Object.entries(pdpProduct.outOfStock).every(([name, value]) => options?.[name] === value);
}

export function cartLines(cart) {
  return (cart?.itemsV2?.items ?? []).map((item) => ({
    uid: item.uid,
    sku: item.product?.sku,
    variant: item.configured_variant?.sku ?? null,
    quantity: item.quantity,
    price: item.prices?.price?.value,
    options: Object.fromEntries((item.configurable_options ?? [])
      .map((option) => [option.option_label, option.value_label])),
  }));
}

const sameOptions = (shown, line) => {
  const names = Object.keys(shown);
  return names.length === Object.keys(line).length
    && names.every((name) => shown[name] === line[name]);
};

// Network faults injected into the addProductsToCart request: a slow response, an HTTP 500,
// a request that never leaves the browser, and a request the server applies whose response is lost.
export const faultKinds = ['delay', 'fail', 'offline', 'lostResponse'];
const failingFaults = new Set(['fail', 'offline', 'lostResponse']);

// Compares two fresh backend cart reads taken around one Add to Cart click. `fault` is the
// fault actually injected into that click's request, if any.
export function compareAddToShown(shown, before, after, { alert = null, fault = null } = {}) {
  const result = [];
  const previous = new Map(cartLines(before).map((line) => [line.uid, line]));
  const lines = cartLines(after);
  const changed = lines.filter((line) => previous.get(line.uid)?.quantity !== line.quantity);
  const removed = [...previous.keys()].filter((uid) => !lines.some((line) => line.uid === uid));
  if (removed.length) result.push('removedLines');
  if (lines.some((line) => isOutOfStockSelection(line.options))) result.push('outOfStockInCart');
  if (failingFaults.has(fault) && !shown.buttonDisabled && !alert) result.push('silentFailure');
  // The server applied a lost-response add, so the cart may hold it despite the alert.
  const mayHaveAdded = fault === 'lostResponse';
  const expectsAdd = !shown.buttonDisabled && (!alert || mayHaveAdded);
  if (!expectsAdd) {
    if (changed.length) result.push('unexpectedChange');
    return result;
  }
  if (mayHaveAdded && !changed.length) return result;
  if (changed.length !== 1) {
    result.push(changed.length ? 'multipleLinesChanged' : 'nothingAdded');
    return result;
  }
  const [line] = changed;
  const delta = line.quantity - (previous.get(line.uid)?.quantity ?? 0);
  if (line.sku !== pdpProduct.sku) result.push('sku');
  if (!sameOptions(shown.options, line.options)) result.push('options');
  if (delta !== shown.quantity) result.push('quantity');
  if (typeof shown.price !== 'number' || Math.abs(line.price - shown.price) >= 0.005) {
    result.push('price');
  }
  if ((after?.total_quantity ?? 0) - (before?.total_quantity ?? 0) !== shown.quantity) {
    result.push('totalQuantity');
  }
  return result;
}

const quantitiesBySku = (entries) => entries.reduce(
  (map, [sku, quantity]) => map.set(sku, (map.get(sku) ?? 0) + quantity),
  new Map(),
);

// Compares the cart drop-in cache (sessionStorage DROPIN__CART__CART__DATA, keyed by variant
// SKU) with a fresh backend cart read.
export function compareCacheToBackend(cache, cart) {
  const result = [];
  if ((cache?.totalQuantity ?? 0) !== (cart?.total_quantity ?? 0)) result.push('cacheTotalQuantity');
  const cached = quantitiesBySku((cache?.items ?? []).map((item) => [item.sku, item.quantity]));
  const backend = quantitiesBySku(cartLines(cart)
    .map((line) => [line.variant ?? line.sku, line.quantity]));
  const skus = new Set([...cached.keys(), ...backend.keys()]);
  if ([...skus].some((sku) => cached.get(sku) !== backend.get(sku))) result.push('cacheLines');
  return result;
}
