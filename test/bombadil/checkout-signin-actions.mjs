import { extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { backendProbe } from './checkout-state.mjs';
import { captureMethodCheckout, compareRejectedMethodCheckout } from './checkout-method-policy.mjs';
import { savedAddressRadioNames } from './checkout-fuzz-policy.mjs';
import { cartQuantities, compareMergedCart } from './signout-cart-policy.mjs';
import { guestCheckoutProblems, signInCartQuery } from './checkout-signin-policy.mjs';

const key = 'bombadil-signin';
const read = (window) => JSON.parse(window.sessionStorage.getItem(key) || '{"stage":"cancel","checks":{}}');
const save = (window, update) => {
  window.sessionStorage.setItem(key, JSON.stringify({ ...read(window), ...update }));
};
const wait = (window, ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
const visible = (element) => Boolean(element && element.getBoundingClientRect().height > 0
  && !element.closest('[hidden], [inert]'));
const authToken = (window) => window.document.cookie.match(/(?:^|;\s*)auth_dropin_user_token=([^;]+)/)?.[1];
const signedIn = (window) => Boolean(authToken(window));
const cartId = (window) => window.document.cookie.match(/(?:^|;\s*)DROPIN__CART__CART-ID=([^;]+)/)?.[1];
const dialog = (document) => document.querySelector('dialog[open]:has(.auth-sign-in-form)');
const guestInputs = (document) => Object.fromEntries([...document.querySelectorAll(
  '#customer-email, .checkout__shipping-form input[id], .checkout__shipping-form select[id], '
  + '.checkout__billing-form input[id], .checkout__billing-form select[id]',
)].filter(visible).map((input) => [input.id, input.type === 'checkbox' ? input.checked : input.value])
  .sort(([a], [b]) => a.localeCompare(b)));

const waitFor = async (window, predicate, message, limit = 15000) => {
  const deadline = window.performance.now() + limit;
  while (!predicate()) {
    if (window.performance.now() >= deadline) throw new Error(message);
    // eslint-disable-next-line no-await-in-loop
    await wait(window, 100);
  }
};

async function freshCart(window, customer) {
  const probe = backendProbe(window);
  const { fetchGraphQl } = await import(
    `${window.location.origin}/scripts/__dropins__/storefront-auth/api.js`
  );
  const controller = new window.AbortController();
  const timer = window.setTimeout(() => controller.abort(), 15000);
  try {
    const deadline = window.performance.now() + 15000;
    while (window.performance.now() < deadline) {
      // eslint-disable-next-line no-await-in-loop
      await waitFor(
        window,
        () => !probe.inFlight
        && window.performance.now() - probe.lastInputAt >= 2000
        && window.performance.now() - probe.lastResponseAt >= 1000,
        'Checkout saves did not settle before sign-in cart read.',
        Math.min(10000, Math.max(1, deadline - window.performance.now())),
      );
      const identity = JSON.stringify([cartId(window), authToken(window)]);
      const inputAt = probe.lastInputAt;
      const responseAt = probe.lastResponseAt;
      if (customer !== signedIn(window) || (!customer && !cartId(window))) {
        throw new Error('Unexpected cart owner during sign-in readback.');
      }
      // eslint-disable-next-line no-await-in-loop
      const result = await fetchGraphQl(signInCartQuery(customer), {
        method: 'POST',
        cache: 'no-store',
        signal: controller.signal,
        ...(customer ? {} : { variables: { id: decodeURIComponent(cartId(window)) } }),
      });
      if (result.errors?.length) throw new Error('Independent sign-in cart read failed.');
      if (!probe.inFlight && inputAt === probe.lastInputAt && responseAt === probe.lastResponseAt
        && identity === JSON.stringify([cartId(window), authToken(window)])) {
        const cart = customer ? result.data?.customerCart : result.data?.cart;
        const quantities = cartQuantities(cart);
        return { cart, quantities, customer: result.data?.customer };
      }
    }
    throw new Error('Independent sign-in cart read never settled.');
  } finally {
    window.clearTimeout(timer);
  }
}

async function captureGuest(window) {
  const result = await freshCart(window, false);
  return {
    quantities: result.quantities,
    cartId: cartId(window),
    inputs: guestInputs(window.document),
    path: window.location.pathname,
    signedIn: signedIn(window),
    guestEmailVisible: visible(window.document.getElementById('customer-email')),
  };
}

async function openForm(document, window) {
  const link = [...document.querySelectorAll('.checkout-login-form__link')]
    .find((element) => visible(element) && /sign in/i.test(element.textContent));
  if (!link) throw new Error('Checkout Sign in link unavailable.');
  link.click();
  await waitFor(
    window,
    () => dialog(document)?.querySelector('input[name="password"]'),
    'Checkout sign-in dialog did not open.',
  );
}

async function fillForm(document, window, password) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  const values = { email: window.sessionStorage.getItem('bombadil-customer-email'), password };
  const entries = Object.entries(values);
  for (let index = 0; index < entries.length; index += 1) {
    const [name, value] = entries[index];
    const input = dialog(document)?.querySelector(`input[name="${name}"]`);
    if (!input || !value) throw new Error('Sign-in credentials or inputs unavailable.');
    input.focus();
    setter.call(input, value);
    ['input', 'change'].forEach((type) => input.dispatchEvent(new window.Event(type, { bubbles: true })));
    // The drop-in debounces onValue; blurring sooner can restore its previous controlled value.
    // eslint-disable-next-line no-await-in-loop
    await wait(window, 350);
    input.blur();
    // eslint-disable-next-line no-await-in-loop
    await wait(window, 100);
    if (dialog(document)?.querySelector(`input[name="${name}"]`)?.value !== value) {
      throw new Error('Sign-in input did not retain the entered value.');
    }
  }
}

async function closeForm(document, window) {
  const close = dialog(document)?.querySelector('button[aria-label="Close"]');
  if (!close) throw new Error('Sign-in dialog close button unavailable.');
  close.click();
  await waitFor(window, () => !dialog(document), 'Sign-in dialog did not close.');
}

function submitForm(document) {
  const button = dialog(document)?.querySelector('button[type="submit"]');
  if (!visible(button) || button.disabled) throw new Error('Sign-in submit button unavailable.');
  button.click();
}

export const signInReport = extract(({ window }) => {
  const probe = backendProbe(window);
  probe.blockOrders = true;
  const report = read(window);
  if (report.pending === 'verify' && report.pendingPage !== probe.page) {
    save(window, { pending: null });
  }
  return {
    ...read(window),
    page: probe.page,
    guestCheckout: Boolean(window.sessionStorage.getItem('bombadil-guest-checkout')),
    backendErrors: probe.backendErrors,
    observedCart: probe.cart,
  };
});

export const advanceSignIn = registerCustomAction('exerciseCheckoutSignIn', async (document, window) => {
  const report = read(window);
  const { stage } = report;
  if (window.location.pathname !== '/checkout' || report.pending || report.error
    || stage === 'complete'
    || (stage !== 'verify' && !visible(document.getElementById('customer-email')))
    || (stage === 'verify' && !signedIn(window))) return;
  save(window, { pending: stage, pendingPage: backendProbe(window).page });
  const run = async () => {
    const password = window.sessionStorage.getItem('bombadil-customer-password');
    if (stage !== 'verify' && !password) throw new Error('Synthetic customer password unavailable.');
    if (stage === 'cancel' || stage === 'rejected') {
      const before = await captureGuest(window);
      await openForm(document, window);
      await fillForm(document, window, `${password}-incorrect`);
      let rejection;
      let feedback;
      if (stage === 'rejected') {
        const probe = backendProbe(window);
        const start = window.performance.now();
        const oldFeedback = dialog(document)?.innerText || '';
        submitForm(document);
        await waitFor(window, () => {
          rejection = probe.backendErrors.find((error) => error.at >= start
            && /^(?:GET_CUSTOMER_TOKEN|generate_?customer_?token)$/i.test(error.operation));
          return rejection || signedIn(window);
        }, 'No rejected sign-in response observed.');
        await waitFor(window, () => {
          feedback = [...(dialog(document)?.querySelectorAll(
            '[role="alert"], .dropin-in-line-alert, .dropin-alert-banner, .dropin-field__hint--error',
          ) || [])].filter(visible).map((element) => element.textContent.trim()).filter(Boolean)
            .find((text) => !oldFeedback.includes(text));
          return feedback || signedIn(window);
        }, 'Rejected sign-in did not show new visible feedback.', 4000);
      }
      await closeForm(document, window);
      const after = await captureGuest(window);
      const differences = guestCheckoutProblems(before, after);
      if (stage === 'rejected' && !rejection) differences.push('sign-in was not rejected');
      save(window, {
        stage: stage === 'cancel' ? 'rejected' : 'success',
        pending: null,
        checks: {
          ...read(window).checks,
          [stage]: { differences, feedback, rejectionObserved: Boolean(rejection) },
        },
      });
      return;
    }
    if (stage === 'success') {
      const guest = await freshCart(window, false);
      const { customer } = JSON.parse(window.sessionStorage.getItem('bombadil-signout-cart') || '{}');
      if (!customer || !Object.keys(guest.quantities).length) {
        throw new Error('Sign-in merge baselines unavailable.');
      }
      await openForm(document, window);
      await fillForm(document, window, password);
      // Authentication may reload checkout, so persist the read-only next step before submitting.
      save(window, {
        stage: 'verify', pending: null, customerCart: customer, guestCart: guest.quantities,
      });
      submitForm(document);
      return;
    }
    const { customerCart: customer, guestCart } = report;
    await waitFor(
      window,
      () => signedIn(window)
      && !visible(document.getElementById('customer-email')) && !dialog(document)
      && [...document.querySelectorAll('.checkout-login-form__link')]
        .some((element) => visible(element) && /sign out/i.test(element.textContent)),
      'Successful sign-in did not reach customer checkout.',
    );
    window.sessionStorage.removeItem('bombadil-customer-password');
    let result;
    let differences;
    let shown;
    const deadline = window.performance.now() + 10000;
    do {
      // eslint-disable-next-line no-await-in-loop
      result = await freshCart(window, true);
      shown = captureMethodCheckout(document);
      differences = compareRejectedMethodCheckout(shown, result.cart).differences;
      if (result.customer?.email !== window.sessionStorage.getItem('bombadil-customer-email')) {
        differences.push('authenticated customer identity');
      }
      if (!Array.isArray(result.customer?.addresses)) throw new Error('Customer address read incomplete.');
      const expected = result.customer.addresses.map((address) => String(address.id)).sort();
      const { is_virtual: isVirtual } = result.cart;
      const addressProblems = ['shipping', 'billing'].flatMap((kind, index) => {
        if (isVirtual && kind === 'shipping') return [];
        if (kind === 'billing' && document.querySelector(
          '.checkout-bill-to-shipping-address__checkbox',
        )?.checked) return [];
        const ids = [...document.querySelectorAll(
          `.checkout__${kind}-form input[name="${savedAddressRadioNames[index]}"]`,
        )].map((radio) => radio.value).filter((value) => value !== '0').sort();
        return JSON.stringify(ids) !== JSON.stringify(expected) ? [`${kind} saved addresses`] : [];
      });
      differences.push(...addressProblems);
      if (compareMergedCart(customer, guestCart, result.quantities).length) differences.push('merged cart quantities');
      if (differences.length) {
        // eslint-disable-next-line no-await-in-loop
        await wait(window, 500);
      }
    } while (differences.length && window.performance.now() < deadline);
    save(window, {
      stage: 'complete',
      pending: null,
      checks: {
        ...read(window).checks,
        success: {
          differences,
          expectedCustomerCart: customer,
          guestCart,
          actualCart: result.quantities,
          shown,
        },
      },
    });
  };
  run().catch((error) => {
    const message = String(error.message || error);
    const kind = stage === 'verify' ? 'success' : stage;
    save(window, {
      pending: null,
      error: message,
      checks: { ...read(window).checks, [kind]: { differences: [message] } },
    });
  });
});
