import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { model } from './harness.mjs';

const events = gs.oneOf(
  gs.sampledFrom(['submit', 'place-order']),
  gs.composite((tc) => `${tc.draw(gs.sampledFrom([
    'payment-ok', 'payment-no-effect', 'payment-timeout',
    'reconcile-payment-ok', 'reconcile-payment-no-effect',
    'payment-valid', 'payment-voided',
    'order-ok', 'order-no-effect', 'order-timeout',
    'reconcile-order-ok', 'reconcile-order-no-effect', 'order-cart-inactive',
  ]))}:${tc.draw(gs.integers({ minValue: 0, maxValue: 5 }))}`),
);

test('executable trace adapter preserves the proved accounting invariant, including stale IDs', () => {
  hegel.test((tc) => {
    const trace = tc.draw(gs.arrays(events, { maxSize: 60 }), 'events');
    const states = model(trace);
    assert.equal(states.length, trace.length + 1);
    states.forEach((state) => {
      const released = state.paymentNoEffects + state.paymentVoids;
      assert.ok(state.paymentRequests >= released);
      assert.ok(state.paymentRequests <= released + 1);
      assert.ok(state.orderRequests >= state.orderNoEffects);
      assert.ok(state.orderRequests <= state.orderNoEffects + 1);
      if (state.orderRequests > state.orderNoEffects) assert.equal(state.paymentConfirmed, true);
    });
  }, { testCases: 100 });
});

test('an ambiguous payment blocks retries until authoritative no-effect reconciliation', () => {
  const states = model([
    'submit', 'payment-timeout:1', 'submit', 'reconcile-payment-no-effect:1',
    'submit', 'payment-ok:1', 'payment-ok:2', 'place-order',
  ]);
  assert.equal(states[3].paymentRequests, 1);
  assert.equal(states[3].phase, 'payment-unknown');
  assert.equal(states[6].phase, 'paying', 'late success for request 1 cannot complete request 2');
  assert.equal(states.at(-1).orderRequests, 1);
});

test('order reconciliation can confirm without resubmitting payment or the order', () => {
  const final = model([
    'submit', 'payment-ok:1', 'place-order', 'order-timeout:1',
    'submit', 'place-order', 'reconcile-order-ok:1', 'place-order',
  ]).at(-1);
  assert.equal(final.phase, 'confirmed');
  assert.equal(final.paymentRequests, 1);
  assert.equal(final.orderRequests, 1);
});

test('an order no-effect requires a payment-order lookup before reusing or replacing payment', () => {
  const prefix = ['submit', 'payment-ok:1', 'place-order', 'order-no-effect:1'];
  const blocked = model([...prefix, 'place-order', 'submit']).at(-1);
  assert.equal(blocked.phase, 'revalidating');
  assert.equal(blocked.orderRequests, 1);
  assert.equal(blocked.paymentRequests, 1);
  assert.equal(model([...prefix, 'payment-valid:1', 'place-order']).at(-1).orderRequests, 2);
  const voided = model([...prefix, 'payment-voided:1', 'submit']).at(-1);
  assert.equal(voided.paymentRequests, 2);
  assert.equal(voided.paymentVoids, 1);
});

test('CART_NOT_ACTIVE is evidence of an existing order, never a retryable no-effect', () => {
  const final = model([
    'submit', 'payment-ok:1', 'place-order', 'order-timeout:1',
    'order-cart-inactive:1', 'payment-valid:1', 'place-order',
  ]).at(-1);
  assert.equal(final.phase, 'confirmed');
  assert.equal(final.orderNoEffects, 0);
  assert.equal(final.orderRequests, 1);
});

test('malformed trace events are errors rather than silently ignored actions', () => {
  const result = spawnSync(
    fileURLToPath(new URL('../.lake/build/bin/payment-model', import.meta.url)),
    [],
    { input: '["payment-ok:invalid"]', encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid request ID/);
});
