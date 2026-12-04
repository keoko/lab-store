import { always, eventually } from '@antithesishq/bombadil';
import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { testGuest, testOrderGuardProblems } from './checkout-policy.mjs';
import {
  captureCheckoutIntent, compareCartToIntent, compareOrderToIntent, orderIntegrityQuery,
} from './order-integrity.mjs';

export {
  noConsoleErrors,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
  cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
  staysInCheckoutFlow,
  checkoutBecomesUsable,
  atMostOneTestOrder,
  orderAttemptCompletes,
} from './checkout-specification.mjs';

const checkoutIntegrity = extract(({ window }) => {
  const report = JSON.parse(window.sessionStorage.getItem('bombadil-order-integrity') || '{}');
  const { token: _token, ...publicReport } = report;
  return publicReport;
});

export const savedOrderMatchesFrontend = always(() => checkoutIntegrity.current.status !== 'failed');
export const atMostOneIntegrityOrderEvent = always(
  () => (checkoutIntegrity.current.orderEvents || 0) <= 1,
);
export const orderReadbackCompletes = eventually(() => checkoutIntegrity.current.status === 'passed')
  .within(90, 'seconds');

const advance = registerCustomAction('verifyPersistedCheckoutData', async (document, window) => {
  const key = 'bombadil-order-integrity';
  const report = JSON.parse(window.sessionStorage.getItem(key) || '{"stage":"seed"}');
  const save = () => window.sessionStorage.setItem(key, JSON.stringify(report));
  const pause = (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
  const waitFor = async (predicate) => {
    const deadline = Date.now() + 10000;
    while (!predicate()) {
      if (Date.now() >= deadline) throw new Error('Checkout control did not become ready.');
      // eslint-disable-next-line no-await-in-loop
      await pause(200);
    }
  };
  const setInput = async (id, value) => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing checkout input: ${id}`);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(element, value);
    ['input', 'change', 'blur'].forEach((name) => {
      element.dispatchEvent(new window.Event(name, { bubbles: true }));
    });
    await pause(150);
  };
  const fillAddress = async (prefix, street) => {
    const country = document.getElementById(`${prefix}_country_code`);
    if (!country) throw new Error(`Missing ${prefix} country.`);
    if (country.value !== 'US') {
      country.value = 'US';
      country.dispatchEvent(new window.Event('change', { bubbles: true }));
    }
    await pause(300);
    const fields = {
      firstname: testGuest.firstName,
      lastname: testGuest.lastName,
      street,
      city: testGuest.city,
      postcode: testGuest.postCode,
      telephone: testGuest.telephone,
    };
    const region = document.getElementById(`${prefix}_region`);
    const texas = region && [...region.options].find((option) => option.textContent === 'Texas');
    if (!texas) throw new Error(`Missing ${prefix} Texas region.`);
    region.value = texas.value;
    region.dispatchEvent(new window.Event('change', { bubbles: true }));
    const entries = Object.entries(fields);
    for (let index = 0; index < entries.length; index += 1) {
      // Re-query every field because address updates can replace the form.
      // eslint-disable-next-line no-await-in-loop
      await setInput(`${prefix}_${entries[index][0]}`, entries[index][1]);
    }
  };
  try {
    if (report.status) {
      await pause(500);
      return;
    }
    if (report.stage === 'seed') {
      if (window.location.pathname !== '/cart') throw new Error('Integrity setup must start on /cart.');
      if (document.querySelector('.commerce-cart')?.dataset.blockStatus !== 'loaded') {
        await pause(500);
        return;
      }
      const { addProductsToCart } = await import(
        `${window.location.origin}/scripts/__dropins__/storefront-cart/api.js`
      );
      const cached = JSON.parse(window.sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
      if (!cached?.totalQuantity) await addProductsToCart([{ sku: 'ADB150', quantity: 1 }]);
      report.stage = 'prepare';
      save();
      window.location.assign('/checkout');
      return;
    }
    if (report.stage === 'prepare') {
      if (!document.getElementById('customer-email')
        || !document.getElementById('shipping_firstname')) {
        await pause(500);
        return;
      }
      await setInput('customer-email', testGuest.email);
      await fillAddress('shipping', '100 Test Street');
      await pause(1500);
      const billingCheckbox = 'input[name="checkout-bill-to-shipping-address__checkbox"]';
      await waitFor(() => {
        const checkbox = document.querySelector(billingCheckbox);
        return checkbox && !checkbox.disabled;
      });
      const sameAddress = document.querySelector(billingCheckbox);
      if (sameAddress.checked) sameAddress.click();
      await pause(500);
      await fillAddress('billing', '100 Test Street');
      await setInput('shipping_street', '101 Test Street');
      await pause(1500);
      // Shipping options are busy (disabled) while an address save is in flight, and a click
      // on a disabled radio is ignored, so keep re-querying and clicking until flat rate sticks.
      await waitFor(() => {
        const busy = document.querySelector('.checkout-shipping-methods__options--busy');
        const option = document.querySelector('input[name="shipping-method"][value="flatrate - flatrate"]');
        if (!option || busy || option.disabled) return false;
        if (!option.checked) option.click();
        return option.checked;
      });
      const shipping = document.querySelector('input[name="shipping-method"][value="flatrate - flatrate"]');
      const payment = document.querySelector('input[name="payment-method"][value="checkmo"]');
      if (!shipping || !payment) throw new Error('Approved offline payment / flat-rate shipping unavailable.');
      if (!shipping.checked) shipping.click();
      if (!payment.checked) payment.click();
      const terms = [...document.querySelectorAll('.checkout__terms-and-conditions input[type="checkbox"]')];
      const { getStoreConfigCache } = await import(
        `${window.location.origin}/scripts/__dropins__/storefront-checkout/api.js`
      );
      if (!terms.length && getStoreConfigCache()?.agreementsEnabled !== false) {
        throw new Error('Enabled checkout terms are missing.');
      }
      terms.forEach((term) => { if (!term.checked) term.click(); });
      report.preparedAt = Date.now();
      report.stage = 'submit';
      save();
      return;
    }
    if (report.stage === 'submit') {
      if (Date.now() - report.preparedAt < 12000) {
        const checked = document.querySelector('input[name="shipping-method"]:checked')?.value ?? null;
        report.shippingTimeline ??= [];
        if (report.shippingTimeline.at(-1)?.checked !== checked) {
          report.shippingTimeline.push({ afterMs: Date.now() - report.preparedAt, checked });
          save();
        }
        await pause(500);
        return;
      }
      const { events } = await import(`${window.location.origin}/scripts/__dropins__/tools/event-bus.js`);
      const { getCart } = await import(`${window.location.origin}/scripts/__dropins__/storefront-checkout/api.js`);
      const frontend = events.lastPayload('checkout/updated');
      const method = frontend?.shippingAddresses?.[0]?.selectedShippingMethod;
      const intent = captureCheckoutIntent(document, method);
      if (intent.shipping_address.street[0] !== '101 Test Street'
        || intent.billing_address.street[0] !== '100 Test Street') {
        throw new Error('Final edited shipping and distinct billing inputs did not persist in the UI.');
      }
      const cart = await getCart();
      const state = {
        path: window.location.pathname,
        attempted: Boolean(window.sessionStorage.getItem('bombadil-order-attempted')),
        prepared: true,
        preparedAge: Date.now() - report.preparedAt,
        termsAccepted: [...document.querySelectorAll('.checkout__terms-and-conditions input[type="checkbox"]')]
          .every((term) => term.checked),
        offlinePayment: intent.payment_method === 'checkmo',
        shippingSelected: intent.shipping_value === 'flatrate - flatrate',
      };
      const guardProblems = testOrderGuardProblems(state, cart);
      if (guardProblems.length) {
        const summarize = (address) => address && {
          firstName: address.firstName,
          lastName: address.lastName,
          street: address.street,
          city: address.city,
          postCode: address.postCode,
          country: address.country?.code,
          telephone: address.telephone,
        };
        report.differences = guardProblems;
        report.guardCart = {
          isGuest: cart?.isGuest,
          isEmpty: cart?.isEmpty,
          email: cart?.email,
          payment: cart?.selectedPaymentMethod?.code,
          billing: summarize(cart?.billingAddress),
          shipping: cart?.shippingAddresses?.map((address) => ({
            ...summarize(address),
            method: address.selectedShippingMethod?.code,
          })),
        };
        report.guardState = state;
        report.guardShipping = {
          uiChecked: document.querySelector('input[name="shipping-method"]:checked')?.value ?? null,
          uiOptions: [...document.querySelectorAll('input[name="shipping-method"]')].map((input) => input.value),
          available: (cart?.shippingAddresses?.[0]?.availableShippingMethods ?? [])
            .map((option) => `${option.carrier?.code}_${option.code} ${option.amount?.value}`),
          syncError: document.querySelector('.checkout-shipping-methods__error')?.textContent.trim() || null,
        };
        throw new Error('Synthetic sandbox order guard rejected the cart.');
      }
      const mismatches = compareCartToIntent(intent, cart);
      if (mismatches.length) {
        report.differences = mismatches;
        throw new Error('Backend cart differs from frontend intent; no order submitted.');
      }
      const button = document.querySelector('.checkout-place-order__button');
      if (!button || button.disabled) throw new Error('Place order button is not usable.');
      report.intent = intent;
      report.stage = 'readback';
      window.sessionStorage.setItem('bombadil-order-attempted', String(Date.now()));
      events.on('order/placed', (order) => {
        const current = JSON.parse(window.sessionStorage.getItem(key));
        current.number = order.number;
        current.token = order.token;
        current.orderEvents = (current.orderEvents || 0) + 1;
        window.sessionStorage.setItem(key, JSON.stringify(current));
      });
      save();
      button.click();
      return;
    }
    if (report.stage === 'readback') {
      if (!report.token || !report.number) {
        await pause(500);
        return;
      }
      const { fetchGraphQl } = await import(`${window.location.origin}/scripts/__dropins__/storefront-order/api.js`);
      const response = await fetchGraphQl(orderIntegrityQuery, {
        method: 'POST', cache: 'no-store', variables: { token: report.token },
      });
      if (response.errors?.length || !response.data?.guestOrderByToken) {
        throw new Error('Independent Commerce order readback failed.');
      }
      report.order = response.data.guestOrderByToken;
      report.differences = compareOrderToIntent(report.intent, report.order, report.number);
      report.status = report.differences.length ? 'failed' : 'passed';
      save();
    }
  } catch (error) {
    report.status = 'failed';
    report.error = error.message;
    save();
  }
});

// Offered only after the read-back passed; run.mjs stops Bombadil when it sees this action.
const readBackDone = registerCustomAction('orderReadBack', async (document, window) => {
  await new Promise((resolve) => { window.setTimeout(resolve, 500); });
});

export const integrityScenario = actions(() => [
  checkoutIntegrity.current.status === 'passed' ? readBackDone() : advance(),
]);
