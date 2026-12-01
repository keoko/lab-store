import assert from 'node:assert/strict';
import { test } from 'node:test';
import { realSDK } from './real-sdk-harness.mjs';
import { track, waitFor } from './dropin-harness.mjs';
import { model } from './harness.mjs';

test('real external SDK creates a payment order and reports provider success to the real drop-in', async (context) => {
  const harness = await realSDK(context);
  const call = track(harness.api.submitCreditCard());
  await waitFor(() => harness.paymentOrders() === 1, 'real SDK issues CreatePaymentOrder');
  harness.providerCalls[0].response.resolve({ liabilityShift: 'POSSIBLE' });
  await call.done;
  assert.equal(call.status, 'fulfilled');
  assert.equal(harness.providerCalls.length, 1);
});

test('real external SDK re-renders fields and calls onError after a provider rejection', async (context) => {
  const harness = await realSDK(context);
  const call = track(harness.api.submitCreditCard());
  await waitFor(() => harness.paymentOrders() === 1, 'real SDK creates one payment order');
  harness.providerCalls[0].response.reject(new Error('Synthetic provider response loss'));
  await call.done;
  assert.equal(call.status, 'rejected');
  assert.equal(call.value.localized, true);
  assert.equal(harness.teardownCalls(), 1);
  await harness.makeValid();
  const retry = track(harness.api.submitCreditCard());
  await waitFor(() => harness.paymentOrders() === 2, 'caller retry creates a new payment order');
  const reference = model(['submit', 'payment-timeout:1', 'submit']).at(-1);
  assert.equal(reference.phase, 'payment-unknown');
  assert.equal(reference.paymentRequests, 1, 'a generic provider error does not prove no effect');
  harness.providerCalls[1].response.resolve({ liabilityShift: 'POSSIBLE' });
  await retry.done;
  assert.equal(retry.status, 'fulfilled');
});

test('real external SDK forwards overlaps when the lower provider accepts both calls', async (context) => {
  const harness = await realSDK(context);
  const first = track(harness.api.submitCreditCard());
  const second = track(harness.api.submitCreditCard());
  await waitFor(
    () => harness.providerCalls.length === 2 && harness.paymentOrders() === 2,
    'two provider calls create two payment orders',
  );
  harness.providerCalls[0].response.resolve({ liabilityShift: 'POSSIBLE' });
  harness.providerCalls[1].response.resolve({ liabilityShift: 'POSSIBLE' });
  await waitFor(() => second.status === 'fulfilled', 'second caller completes');
  assert.equal(first.status, 'pending');
});

test('a provider single-flight rejection still reaches the real SDK error teardown path', async (context) => {
  const harness = await realSDK(context, { singleFlight: true });
  const first = track(harness.api.submitCreditCard());
  const second = track(harness.api.submitCreditCard());
  await waitFor(() => second.status === 'rejected', 'overlap rejects through real SDK onError');
  assert.equal(harness.providerCalls.length, 1, 'provider guard suppresses duplicate provider work');
  assert.equal(harness.teardownCalls(), 1, 'real SDK tears down the shared hosted-fields instance');
  harness.providerCalls[0].response.resolve({ liabilityShift: 'POSSIBLE' });
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  assert.equal(first.status, 'pending', 'the original drop-in completion reference was replaced');
});

test('conditional: a provider completing after teardown can satisfy a newer attempt', async (context) => {
  const harness = await realSDK(context, { singleFlight: true });
  const first = track(harness.api.submitCreditCard());
  const overlap = track(harness.api.submitCreditCard());
  await waitFor(() => overlap.status === 'rejected', 'provider rejects the overlap');
  await harness.makeValid();
  const retry = track(harness.api.submitCreditCard());
  await waitFor(() => harness.paymentOrders() === 2, 'new fields have a separate provider latch');
  harness.providerCalls[0].response.resolve({ liabilityShift: 'POSSIBLE' });
  await new Promise((resolve) => { setTimeout(resolve, 30); });
  harness.providerCalls[1].response.reject(new Error('Synthetic retry provider failure'));
  await retry.done;
  assert.equal(retry.status, 'fulfilled', 'older success can satisfy the newer completion reference');
  assert.equal(first.status, 'pending');
});
