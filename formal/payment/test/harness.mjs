import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createContext, SourceTextModule } from 'node:vm';

export function model(events) {
  const result = spawnSync(
    fileURLToPath(new URL('../.lake/build/bin/payment-model', import.meta.url)),
    [],
    { input: JSON.stringify(events), encoding: 'utf8', timeout: 10000 },
  );
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return JSON.parse(result.stdout);
}

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

export const tick = () => new Promise((resolve) => { setImmediate(resolve); });

// Evaluate the actual callback declarations without mounting checkout or loading a payment SDK.
// Fail loudly if their enclosing source layout changes; this is not a full drop-in harness.
export async function checkoutHandler({ submitCreditCard, placeOrder }) {
  const source = await readFile(new URL(
    '../../../blocks/commerce-checkout/commerce-checkout.js',
    import.meta.url,
  ), 'utf8');
  const start = source.indexOf('  const trySubmitPaymentServicesCreditCard =');
  const end = source.indexOf('  // First, render the place order component', start);
  assert.ok(start >= 0 && end > start, 'Checkout callback extraction markers changed');
  const context = createContext({
    paymentsApi: {
      PaymentMethodCode: { CREDIT_CARD: 'hosted-card' },
      submitCreditCard,
    },
    orderApi: { placeOrder },
    displayOverlaySpinner: async () => {},
    removeOverlaySpinner: () => {},
    loaderRef: {},
    $loader: {},
    $loaderStatus: {},
    console: { error() {} },
  });
  const module = new SourceTextModule(
    `${source.slice(start, end)}\nexport { handlePlaceOrder };`,
    { context },
  );
  await module.link(() => { throw new Error('Extracted callbacks must have no imports'); });
  await module.evaluate();
  return () => module.namespace.handlePlaceOrder({ cartId: 'synthetic-cart', code: 'hosted-card' });
}
