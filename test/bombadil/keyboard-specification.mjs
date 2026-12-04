import { always, eventually } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { checkoutState, backendProbe } from './checkout-state.mjs';
import { keyboardCartOptions, keyboardProbe, keyboardTrigger } from './keyboard-policy.mjs';
import { assertCouponSandboxEndpoint } from './checkout-coupon-policy.mjs';

export {
  noConsoleErrors, noUncaughtExceptions, noUnhandledPromiseRejections,
  cartCacheIsConsistent, cartBadgeEventuallyAgrees,
} from './specification.mjs';

const keyboardReport = extract(({ document, window }) => {
  const backend = backendProbe(window);
  backend.blockOrders = true;
  const probe = keyboardProbe(document, window);
  probe.check();
  return {
    mode: probe.mode,
    stage: probe.stage,
    opened: probe.opened,
    escaped: probe.escaped,
    tabs: probe.tabs,
    visited: probe.visited.size,
    restored: probe.restored,
    cycles: probe.cycles,
    failures: [...probe.failures],
    setupError: probe.setupError,
    seeding: probe.seeding,
    seeded: probe.seeded,
    triggerReady: Boolean(keyboardTrigger(document, probe.mode)),
    triggerFocused: probe.trigger && document.activeElement === probe.trigger,
    dialogReady: Boolean(probe.dialog?.querySelector('input'))
      && Boolean(probe.dialog?.querySelector('button[aria-label="Close"]')),
    dialogTabs: probe.dialogTabs,
    openAge: probe.openedAt ? window.performance.now() - probe.openedAt : 0,
    focusables: probe.dialog ? [...probe.dialog.querySelectorAll(
      'a[href], button, input, select, textarea, [tabindex]',
    )].filter((element) => !element.disabled && element.tabIndex >= 0
      && element.getBoundingClientRect().height > 0).length : 0,
    blockedOrders: backend.blockedOrderCount,
    orderCount: Number(window.sessionStorage.getItem('bombadil-order-count') || 0),
  };
});

const seed = registerCustomAction('seedKeyboardCart', async (document, window) => {
  const probe = keyboardProbe(document, window);
  if (probe.seeding || probe.seeded || probe.setupError || window.location.pathname !== '/cart') return;
  probe.seeding = true;
  const run = async () => {
    const { getConfigValue } = await import(
      `${window.location.origin}/scripts/__dropins__/tools/lib/aem/configs.js`
    );
    const config = await (await window.fetch('/config.json', { cache: 'no-store' })).json();
    assertCouponSandboxEndpoint(
      config.public?.default?.['commerce-endpoint'],
      getConfigValue('commerce-core-endpoint') || getConfigValue('commerce-endpoint'),
    );
    const { addProductsToCart, getCartDataFromCache } = await import(
      `${window.location.origin}/scripts/__dropins__/storefront-cart/api.js`
    );
    if (document.cookie.includes('auth_dropin_user_token=')) throw new Error('Keyboard cart setup requires a fresh guest.');
    const cart = getCartDataFromCache();
    if (cart?.totalQuantity) throw new Error('Keyboard cart setup requires an empty fresh cart.');
    const { fetchProductData, setEndpoint } = await import(
      `${window.location.origin}/scripts/__dropins__/storefront-pdp/api.js`
    );
    const { CS_FETCH_GRAPHQL } = await import(`${window.location.origin}/scripts/commerce.js`);
    setEndpoint(CS_FETCH_GRAPHQL);
    const product = await fetchProductData('BOMBADIL-TEE');
    const added = await addProductsToCart([{
      sku: 'BOMBADIL-TEE', optionsUIDs: keyboardCartOptions(product), quantity: 1,
    }]);
    if (!added?.items?.some((item) => item.itemType === 'ConfigurableCartItem')) {
      throw new Error('Keyboard setup did not produce an editable configurable cart item.');
    }
    probe.seeded = true;
  };
  run().catch((error) => { probe.setupError = String(error.message || error); })
    .finally(() => { probe.seeding = false; });
});

const focus = registerCustomAction('focusKeyboardDialogTrigger', async (document, window) => {
  const probe = keyboardProbe(document, window);
  if (probe.stage !== 'idle') return;
  const trigger = keyboardTrigger(document, probe.mode);
  if (trigger) {
    probe.trigger = trigger;
    trigger.focus();
  }
});

const pause = registerCustomAction('waitForKeyboardDialog', async (_document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 150); });
});

export const keyboardSetup = checkoutExploration.when(() => keyboardReport.current.mode === 'checkout'
  && !checkoutState.current.prepared && !keyboardReport.current.setupError);

export const keyboardExploration = actions(() => {
  const report = keyboardReport.current;
  if (report.failures.length || report.setupError) return [pause()];
  if (report.mode === 'cart' && !report.seeded) {
    return checkoutState.current.cartReady && !report.seeding ? [seed()] : [pause()];
  }
  if (report.mode === 'checkout' && !checkoutState.current.prepared) return [pause()];
  if (report.stage === 'idle' && report.triggerReady) {
    return report.triggerFocused ? [{ PressKey: { code: 13 } }] : [focus()];
  }
  if (report.stage === 'open' && report.dialogReady && report.openAge >= 700) {
    // Visit at least one full forward cycle before allowing an Escape dismissal.
    if (report.dialogTabs < Math.max(3, report.focusables + 1)) return [{ PressKey: { code: 9 } }];
    return [{ PressKey: { code: 9 } }, { PressKey: { code: 27 } }];
  }
  return [pause()];
});

export const dialogKeyboardContract = always(() => keyboardReport.current.failures.length === 0);
export const keyboardNeverPlacesOrders = always(() => (
  !keyboardReport.current.blockedOrders && !keyboardReport.current.orderCount
));
export const keyboardScenarioCompletes = eventually(() => keyboardReport.current.cycles > 0)
  .within(120, 'seconds');
