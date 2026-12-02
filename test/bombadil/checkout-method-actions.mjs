import { registerCustomAction } from '@antithesishq/bombadil/browser';
import { backendProbe } from './checkout-state.mjs';
import {
  captureMethodCheckout, compareRejectedMethodCheckout, rejectedMethodCartQuery,
} from './checkout-method-policy.mjs';
import { applyEdit, checkoutRaceValues } from './checkout-race-actions.mjs';
import { emailRaceDelays } from './checkout-fuzz-policy.mjs';

export function methodReadbackState(window) {
  const probe = backendProbe(window);
  probe.methodReadback ??= {
    running: false, reads: 0, checked: [], checks: [], error: null,
  };
  return probe.methodReadback;
}

export function pendingMethodRejections(window) {
  const probe = backendProbe(window);
  const report = methodReadbackState(window);
  return probe.backendErrors.filter((error) => ['shippingmethod', 'paymentmethod'].includes(error.save)
    && !report.checked.includes(error.at));
}

const sleep = (window, ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });

export const verifyRejectedMethod = registerCustomAction(
  'verifyRejectedMethodCart',
  async (document, window) => {
    const probe = backendProbe(window);
    const report = methodReadbackState(window);
    const pending = pendingMethodRejections(window);
    if (window.location.pathname !== '/checkout' || report.running || !pending.length) return;
    report.running = true;
    const controller = new window.AbortController();
    let timer;
    try {
      const cartIdentity = () => JSON.stringify(
        ['DROPIN__CART__CART-ID', 'auth_dropin_user_token'].map((name) => (
          document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`))?.[1] ?? null
        )),
      );
      const check = async () => {
        const { fetchGraphQl } = await import(
          `${window.location.origin}/scripts/__dropins__/storefront-checkout/api.js`
        );
        while (window.location.pathname === '/checkout' && !controller.signal.aborted) {
          const now = window.performance.now();
          if (probe.inFlight || now - probe.lastInputAt < 2000
            || now - probe.lastResponseAt < 1000
            || document.querySelector('.checkout-shipping-methods__options--busy')) {
            // eslint-disable-next-line no-await-in-loop
            await sleep(window, 200);
          } else {
            const inputAt = probe.lastInputAt;
            const responseAt = probe.lastResponseAt;
            const identity = cartIdentity();
            const [id, token] = JSON.parse(identity);
            const customer = Boolean(token);
            if (!customer && !id) throw new Error('Guest cart ID unavailable for method readback.');
            report.reads += 1;
            // Low-level GraphQL leaves the drop-in cache and probe's page observations untouched.
            // eslint-disable-next-line no-await-in-loop
            const body = await fetchGraphQl(rejectedMethodCartQuery(customer), {
              method: 'POST',
              cache: 'no-store',
              signal: controller.signal,
              ...(customer ? {} : { variables: { id: decodeURIComponent(id) } }),
            });
            if (window.location.pathname !== '/checkout' || controller.signal.aborted) return null;
            if (probe.inFlight || inputAt !== probe.lastInputAt
              || responseAt !== probe.lastResponseAt || identity !== cartIdentity()) {
              // eslint-disable-next-line no-await-in-loop
              await sleep(window, 200);
            } else {
              if (body.errors?.length) throw new Error('Independent method cart read failed.');
              const shown = captureMethodCheckout(document);
              const cart = customer ? body.data?.customerCart : body.data?.cart;
              const result = compareRejectedMethodCheckout(shown, cart);
              return { ...result, shown };
            }
          }
        }
        return null;
      };
      const timeout = new Promise((_resolve, reject) => {
        timer = window.setTimeout(() => {
          controller.abort();
          reject(new Error('Independent method cart read did not settle within 15 seconds.'));
        }, 15000);
      });
      const result = await Promise.race([check(), timeout]);
      if (result) {
        report.checks.push({
          at: Math.round(window.performance.now()),
          rejections: pending.map(({ at, operation, messages }) => ({ at, operation, messages })),
          ...result,
        });
      }
    } catch (error) {
      report.error = String(error.message || error);
    } finally {
      window.clearTimeout(timer);
      report.checked.push(...pending.map(({ at }) => at));
      report.running = false;
    }
  },
);

export const addressThenShippingMethod = registerCustomAction(
  'fuzzAddressThenShippingMethod',
  async (document, window, id, value, method, delay) => {
    const probe = backendProbe(window);
    if (window.location.pathname !== '/checkout'
      || probe.blockOrders !== true || window.fetch !== probe.fetch
      || !id.startsWith('shipping_') || !checkoutRaceValues[id]?.includes(value)
      || !emailRaceDelays.includes(delay) || methodReadbackState(window).running
      || document.getElementById(id)?.value === value) return;
    const findOption = () => [...document.querySelectorAll('input[name="shipping-method"]')]
      .find((input) => input.value === method && !input.disabled && !input.checked
        && !input.closest('[hidden], [inert]')
        && (input.closest('label') || input).getBoundingClientRect().height > 0);
    if (!findOption() || !applyEdit(document, window, id, value)) return;
    if (delay) await sleep(window, delay);
    const option = findOption();
    if (!option || window.location.pathname !== '/checkout') return;
    const race = {
      at: Math.round(window.performance.now()),
      id,
      value,
      method,
      delay,
      addressSavesAtClick: Object.keys(probe.checkoutSaves).filter((save) => save.endsWith('address')),
    };
    probe.addressMethodRaces ??= [];
    probe.addressMethodRaces.push(race);
    if (probe.addressMethodRaces.length > 50) probe.addressMethodRaces.shift();
    option.click();
    await sleep(window, 3500);
  },
);
