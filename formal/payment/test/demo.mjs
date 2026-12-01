import { checkoutHandler, model } from './harness.mjs';
import { paymentDropin, track, waitFor } from './dropin-harness.mjs';

const trace = ['submit', 'payment-timeout:1', 'submit'];
const cleanups = [];
try {
  const dropin = await paymentDropin({ after: (cleanup) => cleanups.push(cleanup) });
  let orders = 0;
  const submit = await checkoutHandler({
    submitCreditCard: dropin.api.submitCreditCard,
    placeOrder: async () => { orders += 1; },
  });
  const first = track(submit());
  await waitFor(() => dropin.submissions.length === 1, 'first external SDK submission');
  dropin.submissions[0].rejectTransport(new Error('Synthetic lost response; provider outcome unknown'));
  await first.done;
  const retry = track(submit());
  await waitFor(() => dropin.submissions.length === 2, 'retry reaches external SDK boundary');
  dropin.submissions[1].success();
  await retry.done;

  console.info(JSON.stringify({
    scenario: 'real Payment Services drop-in: retry after simulated external SDK response loss',
    trace,
    referenceModel: model(trace).at(-1),
    realDropin: { externalSDKSubmissions: dropin.submissions.length, orderCalls: orders },
    realModules: dropin.loadedModules().filter((path) => path.startsWith('storefront-payment-services/')),
    boundary: 'External SDK and order API are faked; DOM is simulated. No live carts, orders or charges.',
    limitation: 'This does not establish that the real SDK permits this sequence or that UI guards allow it.',
  }, null, 2));
} finally {
  cleanups.forEach((cleanup) => cleanup());
}
