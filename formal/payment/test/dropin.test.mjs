import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkoutHandler, model, tick } from './harness.mjs';
import {
  paymentDropin, track, waitFor,
} from './dropin-harness.mjs';

test('real API and rendered CreditCard use the configured SDK boundary without network access', async (context) => {
  const dropin = await paymentDropin(context);
  assert.equal(dropin.instances.length, 2);
  assert.deepEqual(dropin.instances.map((sdk) => sdk.location), ['CHECKOUT', 'PRODUCT_DETAIL']);
  assert.match(dropin.instances[0].options.gqlApiUrl, /^https?:\/\//);
  assert.equal(dropin.renders[0].disableSubmitOnEnter, true);
  assert.equal(await dropin.renders[0].getCartId(), dropin.cart.id);
  assert.equal(dropin.renders[0].getShouldVaultCard(), false);
  const modules = dropin.loadedModules();
  ['storefront-payment-services/api.js', 'storefront-payment-services/containers/CreditCard.js',
    'storefront-payment-services/render.js', 'tools/event-bus.js', 'tools/preact-compat.js']
    .forEach((path) => assert.ok(modules.includes(path), `must execute real module ${path}`));
  assert.equal(dropin.blockedRequests.length, 0);
});

test('real submission rejects before initialization or without a mounted form', async (context) => {
  const cold = await paymentDropin(context, { initialize: false, mount: false });
  await assert.rejects(cold.api.submitCreditCard(), { code: 'payment-services/dropin-not-initialized' });
  const unmounted = await paymentDropin(context, { mount: false });
  await assert.rejects(unmounted.api.submitCreditCard(), { code: 'payment-services/credit-card-form-not-rendered' });
  assert.equal(unmounted.submissions.length, 0);
});

test('real validation focuses an invalid hosted field and never submits it', async (context) => {
  const dropin = await paymentDropin(context);
  dropin.setValidity('expirationDate');
  await assert.rejects(dropin.api.submitCreditCard(), { code: 'payment-services/credit-card-form-invalid' });
  assert.deepEqual(dropin.focused, ['expirationDate']);
  assert.equal(dropin.submissions.length, 0);
});

test('real checkout and payment drop-in wait for SDK success before placing an order', async (context) => {
  const dropin = await paymentDropin(context);
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: dropin.api.submitCreditCard,
    placeOrder: async () => { orders += 1; },
  });
  const pending = track(submit());
  await waitFor(() => dropin.submissions.length === 1, 'one external SDK submission');
  assert.equal(orders, 0);
  dropin.submissions[0].resolveTransport();
  await tick();
  assert.equal(pending.status, 'pending', 'SDK transport completion alone is not payment-flow success');
  assert.equal(orders, 0);
  dropin.submissions[0].success();
  await pending.done;
  const reference = model(['submit', 'payment-ok:1', 'place-order', 'order-ok:1']).at(-1);
  assert.equal(pending.status, 'fulfilled');
  assert.equal(dropin.submissions.length, reference.paymentRequests);
  assert.equal(orders, reference.orderRequests);
});

test('real API rejects an unsupported selected method without submitting hosted fields', async (context) => {
  const dropin = await paymentDropin(context);
  dropin.events.emit('checkout/updated', {
    ...dropin.cart, selectedPaymentMethod: { code: 'checkmo' },
  });
  await assert.rejects(dropin.api.submitCreditCard(), { code: 'payment-services/unsupported-payment-method' });
  assert.equal(dropin.submissions.length, 0);
});

test('real SDK error callback rejects preparation without placing an order', async (context) => {
  const dropin = await paymentDropin(context);
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: dropin.api.submitCreditCard,
    placeOrder: async () => { orders += 1; },
  });
  const pending = track(submit());
  await waitFor(() => dropin.submissions.length === 1, 'external submission before SDK error');
  dropin.submissions[0].error(new Error('Synthetic provider decline'));
  await pending.done;
  assert.equal(pending.status, 'rejected');
  assert.equal(pending.value.localized, true);
  assert.equal(orders, 0);
});

test('real unmount tears down SDK fields and unregisters the active form', async (context) => {
  const dropin = await paymentDropin(context);
  dropin.unmount();
  await assert.rejects(dropin.api.submitCreditCard(), { code: 'payment-services/credit-card-form-not-rendered' });
  assert.equal(dropin.tornDown(), 1);
  assert.equal(dropin.submissions.length, 0);
});

test('characterization: real drop-in forwards overlapping submissions and leaves one caller pending', async (context) => {
  const dropin = await paymentDropin(context);
  const first = track(dropin.api.submitCreditCard());
  const second = track(dropin.api.submitCreditCard());
  assert.equal(dropin.submissions.length, 2, 'the drop-in does not suppress the second SDK call');
  assert.equal(model(['submit', 'submit']).at(-1).paymentRequests, 1);
  dropin.submissions[0].success();
  dropin.submissions[1].success();
  await waitFor(() => second.status === 'fulfilled', 'the second caller completes');
  assert.equal(first.status, 'pending', 'the second call replaced the first completion reference');
});

test('characterization: real drop-in permits retry after external SDK response loss', async (context) => {
  const dropin = await paymentDropin(context);
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: dropin.api.submitCreditCard,
    placeOrder: async () => { orders += 1; },
  });
  const first = track(submit());
  await waitFor(() => dropin.submissions.length === 1, 'first external submission');
  dropin.submissions[0].rejectTransport(new Error('Synthetic response loss after provider acceptance'));
  await first.done;
  assert.equal(first.status, 'rejected');
  assert.equal(first.value.localized, true, 'the real drop-in converts the SDK error for display');
  assert.equal(orders, 0);
  const second = track(submit());
  await waitFor(() => dropin.submissions.length === 2, 'retry reaches the external SDK');
  dropin.submissions[1].success();
  await second.done;
  assert.equal(second.status, 'fulfilled');
  assert.equal(orders, 1);
  const reference = model(['submit', 'payment-timeout:1', 'submit']).at(-1);
  assert.equal(reference.phase, 'payment-unknown');
  assert.equal(reference.paymentRequests, 1);
});

test('characterization: a late external success callback can complete a newer real submission', async (context) => {
  const dropin = await paymentDropin(context);
  const first = track(dropin.api.submitCreditCard());
  dropin.submissions[0].rejectTransport(new Error('Synthetic lost response'));
  await first.done;
  assert.equal(first.status, 'rejected');
  const second = track(dropin.api.submitCreditCard());
  dropin.submissions[1].resolveTransport();
  await tick();
  assert.equal(second.status, 'pending', 'the second flow still needs a success callback');
  dropin.submissions[0].options.onSuccess({ id: 'late-first-payment-order' });
  await second.done;
  assert.equal(second.status, 'fulfilled', 'callbacks share the active completion reference');
});

test('characterization: lost order response repeats real payment preparation on caller retry', async (context) => {
  const dropin = await paymentDropin(context);
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: dropin.api.submitCreditCard,
    placeOrder: async () => {
      orders += 1;
      if (orders === 1) throw new Error('Synthetic response loss after order commit');
    },
  });
  const first = track(submit());
  await waitFor(() => dropin.submissions.length === 1, 'first external submission');
  dropin.submissions[0].success();
  await first.done;
  assert.equal(first.status, 'rejected');
  const second = track(submit());
  await waitFor(() => dropin.submissions.length === 2, 'second external submission');
  dropin.submissions[1].success();
  await second.done;
  assert.equal(second.status, 'fulfilled');
  assert.equal(orders, 2);
  assert.equal(model([
    'submit', 'payment-ok:1', 'place-order', 'order-timeout:1', 'place-order',
  ]).at(-1).orderRequests, 1);
});
