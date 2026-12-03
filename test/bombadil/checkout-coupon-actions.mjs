import { extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { backendProbe } from './checkout-state.mjs';
import { captureMethodCheckout } from './checkout-method-policy.mjs';
import { displayedAmount } from './checkout-fuzz-policy.mjs';
import {
  couponCartQuery, couponCartSnapshot, couponCheckoutProblems,
} from './checkout-coupon-policy.mjs';

const key = 'bombadil-coupon';
const read = (window) => JSON.parse(window.sessionStorage.getItem(key)
  || '{"stage":"apply","checks":{}}');
const save = (window, update) => {
  window.sessionStorage.setItem(key, JSON.stringify({ ...read(window), ...update }));
};
const wait = (window, ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });
const visible = (element) => Boolean(element && element.getBoundingClientRect().height > 0
  && !element.closest('[hidden], [inert]'));
const root = (document) => document.querySelector('.cart-coupons:not(.cart-gift-cards)');
const cookie = (document, name) => document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`))?.[1];
const feedback = (document) => {
  const error = root(document)?.querySelector('[data-testid="coupon-code-error"]');
  return visible(error) ? error.textContent.trim() : '';
};

function capture(document) {
  return {
    ...captureMethodCheckout(document),
    coupons: [...(root(document)?.querySelectorAll('.coupon-code-form__applied-item') || [])]
      .filter(visible).map((tag) => tag.textContent.trim()),
    discounts: [...document.querySelectorAll('[data-testid="summary-discount-total"]')]
      .filter(visible).map((price) => displayedAmount(price.textContent.replace(/\u2212/g, '-'))),
  };
}

async function waitFor(window, predicate, message, limit = 10000) {
  const deadline = window.performance.now() + limit;
  while (!predicate()) {
    if (window.performance.now() >= deadline) throw new Error(message);
    // eslint-disable-next-line no-await-in-loop
    await wait(window, 100);
  }
}

async function freshCart(document, window, problems) {
  const probe = backendProbe(window);
  const { fetchGraphQl } = await import(
    `${window.location.origin}/scripts/__dropins__/storefront-checkout/api.js`
  );
  const controller = new window.AbortController();
  let timer;
  let last;
  const failure = (message) => Object.assign(new Error(message), { last });
  const check = async () => {
    while (!controller.signal.aborted) {
      if (probe.inFlight || window.performance.now() - probe.lastInputAt < 2000
        || window.performance.now() - probe.lastResponseAt < 1000) {
        // eslint-disable-next-line no-await-in-loop
        await wait(window, 100);
      } else {
        const id = cookie(document, 'DROPIN__CART__CART-ID');
        if (!id || cookie(document, 'auth_dropin_user_token')) {
          throw new Error('Coupon scenario requires its synthetic guest cart.');
        }
        const inputAt = probe.lastInputAt;
        const responseAt = probe.lastResponseAt;
        // eslint-disable-next-line no-await-in-loop
        const body = await fetchGraphQl(couponCartQuery, {
          method: 'POST',
          cache: 'no-store',
          signal: controller.signal,
          variables: { id: decodeURIComponent(id) },
        });
        if (controller.signal.aborted) return null;
        if (body.errors?.length) throw new Error('Independent coupon cart read failed.');
        if (!probe.inFlight && inputAt === probe.lastInputAt && responseAt === probe.lastResponseAt
          && id === cookie(document, 'DROPIN__CART__CART-ID')
          && !cookie(document, 'auth_dropin_user_token')) {
          const cart = body.data?.cart;
          const shown = capture(document);
          last = { cart, shown, differences: problems(cart, shown) };
          if (!last.differences.length) return last;
        }
        // eslint-disable-next-line no-await-in-loop
        await wait(window, 200);
      }
    }
    return null;
  };
  try {
    return await Promise.race([check(), new Promise((_resolve, reject) => {
      timer = window.setTimeout(() => {
        reject(failure('Coupon checkout did not converge within 15 seconds.'));
        controller.abort();
      }, 15000);
    })]);
  } finally {
    window.clearTimeout(timer);
    controller.abort();
  }
}

async function openForm(document, window) {
  if (!visible(root(document)?.querySelector('input[name="coupon"]'))) {
    const toggle = root(document)?.querySelector('[role="button"]');
    if (!visible(toggle)) throw new Error('Checkout discount-code accordion unavailable.');
    toggle.click();
  }
  await waitFor(
    window,
    () => visible(root(document)?.querySelector('input[name="coupon"]')),
    'Checkout discount-code input did not open.',
  );
}

async function applyCode(document, window, code) {
  const input = root(document)?.querySelector('input[name="coupon"]');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  input.focus();
  setter.call(input, code);
  ['input', 'change'].forEach((type) => input.dispatchEvent(new window.Event(type, { bubbles: true })));
  await wait(window, 350);
  input.blur();
  const submit = root(document)?.querySelector('button[type="submit"]');
  if (!visible(submit) || submit.disabled || input.value !== code) {
    throw new Error('Checkout coupon could not be submitted through its form.');
  }
  submit.click();
}

export const couponReport = extract(({ window }) => {
  const probe = backendProbe(window);
  probe.blockOrders = true;
  return {
    ...read(window),
    endpoint: window.sessionStorage.getItem('bombadil-coupon-endpoint'),
    observedCart: probe.cart,
  };
});

export const advanceCoupon = registerCustomAction('exerciseCheckoutCoupons', async (document, window) => {
  const report = read(window);
  const { stage } = report;
  const probe = backendProbe(window);
  if (window.location.pathname !== '/checkout' || report.pending || report.error
    || stage === 'complete' || probe.blockOrders !== true || window.fetch !== probe.fetch) return;
  save(window, { pending: stage });
  const run = async () => {
    await openForm(document, window);
    const before = await freshCart(document, window, (cart, shown) => (
      couponCheckoutProblems(shown, cart)
    ));
    const previous = couponCartSnapshot(before.cart);
    const mode = JSON.parse(window.sessionStorage.getItem('bombadil-mode') || '{}');
    const code = mode.couponCode;
    if (!code) throw new Error('Valid sandbox coupon code missing.');
    let rejection;
    let shownFeedback;
    if (stage === 'apply') {
      if (previous.coupons.length) throw new Error('Coupon setup requires a fresh cart with no coupon.');
      save(window, { baseline: previous });
      await applyCode(document, window, code);
    } else if (stage === 'remove') {
      const remove = root(document)?.querySelector('[data-testid^="remove-coupon-"]');
      if (!visible(remove) || remove.disabled) throw new Error('Applied coupon remove button unavailable.');
      remove.click();
    } else if (stage === 'reject') {
      const oldFeedback = feedback(document);
      const start = window.performance.now();
      await applyCode(document, window, `BMB-NO-${window.crypto.randomUUID().slice(0, 20)}`);
      await waitFor(window, () => {
        rejection = probe.backendErrors.find((error) => error.at >= start && error.coupon);
        return rejection;
      }, 'No rejected coupon response observed.');
      await waitFor(window, () => {
        shownFeedback = feedback(document);
        return shownFeedback && shownFeedback !== oldFeedback;
      }, 'Rejected coupon did not show new scoped feedback.', 4000);
    } else {
      throw new Error('Unknown coupon scenario stage.');
    }
    const result = await freshCart(document, window, (cart, shown) => {
      const differences = couponCheckoutProblems(shown, cart, before.cart);
      const snapshot = couponCartSnapshot(cart);
      const expected = stage === 'apply' ? [code] : [];
      if (JSON.stringify(snapshot.coupons) !== JSON.stringify(expected)) {
        differences.push('coupon change did not persist');
      }
      if (stage === 'apply' && snapshot.discount <= previous.discount) {
        differences.push('valid coupon did not produce an additional monetary discount');
      }
      if (stage === 'remove' && Math.abs(snapshot.discount - read(window).baseline.discount) >= 0.005) {
        differences.push('removed coupon discount remains');
      }
      if (stage === 'reject' && JSON.stringify(snapshot) !== JSON.stringify(previous)) {
        differences.push('rejected coupon changed checkout cart');
      }
      return differences;
    });
    save(window, {
      stage: { apply: 'remove', remove: 'reject', reject: 'complete' }[stage],
      pending: null,
      checks: {
        ...read(window).checks,
        [stage]: {
          ...result,
          before: before.cart,
          feedback: shownFeedback,
          rejectionObserved: Boolean(rejection),
        },
      },
    });
  };
  run().catch((error) => {
    const message = String(error.message || error);
    save(window, {
      pending: null,
      error: message,
      checks: {
        ...read(window).checks,
        [stage]: {
          ...error.last,
          differences: error.last?.differences?.length ? error.last.differences : [message],
        },
      },
    });
  });
});
