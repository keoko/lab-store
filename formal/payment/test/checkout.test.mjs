import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  checkoutHandler, deferred, model, tick,
} from './harness.mjs';

test('single-attempt callback effects agree with the model across successful and failed preparation', async () => {
  await hegel.testAsync(async (tc) => {
    const outcome = tc.draw(gs.sampledFrom(['success', 'invalid', 'not-rendered', 'unknown']), 'outcome');
    const waitingTicks = tc.draw(gs.integers({ minValue: 0, maxValue: 4 }), 'waitingTicks');
    const payment = deferred();
    let payments = 0;
    let orders = 0;
    const submit = await checkoutHandler({
      submitCreditCard: () => { payments += 1; return payment.promise; },
      placeOrder: async () => { orders += 1; },
    });
    const pending = submit();
    const completed = pending.catch((error) => error);
    await tick();
    for (let index = 0; index < waitingTicks; index += 1) {
      // eslint-disable-next-line no-await-in-loop
      await tick();
    }
    assert.equal(orders, 0, 'order placement must wait for successful payment preparation');
    if (outcome === 'success') payment.resolve();
    else {
      const codes = {
        invalid: 'payment-services/credit-card-form-invalid',
        'not-rendered': 'payment-services/credit-card-form-not-rendered',
        unknown: 'payment-services/unknown-error',
      };
      payment.reject(Object.assign(new Error('Synthetic payment outcome'), { code: codes[outcome] }));
    }
    const result = await completed;
    const trace = outcome === 'success'
      ? ['submit', 'payment-ok:1', 'place-order', 'order-ok:1']
      : ['submit', outcome === 'unknown' ? 'payment-timeout:1' : 'payment-no-effect:1'];
    const final = model(trace).at(-1);
    assert.equal(payments, final.paymentRequests);
    assert.equal(orders, final.orderRequests);
    assert.equal(Boolean(result), outcome === 'unknown', 'validation aborts are handled; unknown errors propagate');
  }, { testCases: 60 });
});

test('characterization: overlapping callback invocations differ from the model single-flight policy', async () => {
  const payment = deferred();
  let payments = 0;
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: () => { payments += 1; return payment.promise; },
    placeOrder: async () => { orders += 1; },
  });
  const pending = [submit(), submit()];
  await tick();
  const expected = model(['submit', 'submit']).at(-1);
  assert.equal(expected.paymentRequests, 1);
  assert.equal(payments, 2, 'the current callback itself has no single-flight guard');
  payment.resolve();
  await Promise.all(pending);
  assert.equal(orders, 2);
});

test('characterization: retry after a simulated lost payment response starts payment again', async () => {
  let payments = 0;
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: async () => {
      payments += 1;
      if (payments === 1) throw new Error('Simulated response loss after provider acceptance');
    },
    placeOrder: async () => { orders += 1; },
  });
  await assert.rejects(submit(), /Simulated response loss/);
  await submit();
  const expected = model(['submit', 'payment-timeout:1', 'submit']).at(-1);
  assert.equal(expected.phase, 'payment-unknown');
  assert.equal(expected.paymentRequests, 1);
  assert.equal(payments, 2);
  assert.equal(orders, 1);
});

test('characterization: retry after a simulated lost order response repeats both callbacks', async () => {
  let payments = 0;
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: async () => { payments += 1; },
    placeOrder: async () => {
      orders += 1;
      if (orders === 1) throw new Error('Simulated response loss after order commit');
    },
  });
  await assert.rejects(submit(), /Simulated response loss/);
  await submit();
  const expected = model([
    'submit', 'payment-ok:1', 'place-order', 'order-timeout:1', 'submit', 'place-order',
  ]).at(-1);
  assert.equal(expected.phase, 'order-unknown');
  assert.equal(expected.paymentRequests, 1);
  assert.equal(expected.orderRequests, 1);
  assert.equal(payments, 2);
  assert.equal(orders, 2);
});
