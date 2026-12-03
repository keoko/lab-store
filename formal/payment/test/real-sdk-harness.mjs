import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { sdkSource } from '../sdk-source.mjs';
import { deferred } from './harness.mjs';
import { paymentDropin, waitFor } from './dropin-harness.mjs';

export async function realSDK(context, { singleFlight = false, failTeardown = false } = {}) {
  const source = await sdkSource();
  const providerCalls = [];
  const providerHandles = [];
  const graphql = [];
  let paymentOrders = 0;
  let teardownCalls = 0;

  const dropin = await paymentDropin(context, {
    setupExternalSDK: async ({ window, vmContext }) => {
      window.Headers = Headers;
      window.Request = Request;
      window.Response = Response;
      window.TextEncoder = TextEncoder;
      window.TextDecoder = TextDecoder;
      window.fetch = async (url, init) => {
        assert.match(String(url), /graphql$/, 'only the in-memory GraphQL boundary is supported');
        const request = JSON.parse(init.body);
        const { query } = request;
        const operation = request.operationName || query.match(/\b(?:query|mutation)\s+(\w+)/)?.[1];
        graphql.push(operation);
        let data;
        if (operation === 'GetPaymentConfig') {
          data = {
            getPaymentConfig: {
              __typename: 'PaymentConfigOutput',
              apple_pay: null,
              google_pay: null,
              paypal_buttons: null,
              credit_card: {
                __typename: 'HostedFieldsConfig',
                code: 'payment_services_paypal_hosted_fields',
                sdk_params: [
                  { name: 'client-id', value: 'synthetic-not-a-merchant' },
                  { name: 'components', value: 'hosted-fields' },
                ],
                is_visible: true,
                payment_source: 'card',
                three_ds_mode: 'OFF',
                is_vault_enabled: false,
                cc_vault_code: 'payment_services_paypal_vault',
                requires_card_details: true,
              },
            },
          };
        } else if (operation === 'GetCartBillingAddress') {
          data = {
            cart: {
              __typename: 'Cart',
              id: 'formal-synthetic-cart',
              billing_address: null,
            },
          };
        } else if (operation === 'CreatePaymentOrder') {
          paymentOrders += 1;
          data = {
            createPaymentOrder: {
              __typename: 'CreatePaymentOrderOutput',
              id: `synthetic-provider-order-${paymentOrders}`,
              mp_order_id: `synthetic-commerce-payment-${paymentOrders}`,
            },
          };
        } else {
          throw new Error(`Unexpected SDK GraphQL operation: ${operation}`);
        }
        return new Response(JSON.stringify({ data }), {
          headers: { 'content-type': 'application/json' },
        });
      };

      const hostedFields = {
        isEligible: () => true,
        render: async (options) => {
          let active = false;
          const handlers = new Map();
          const handle = {
            on: (name, callback) => { handlers.set(name, callback); },
            focus: async () => {},
            getCardTypes: () => ({ visa: { eligible: true } }),
            teardown: async () => {
              teardownCalls += 1;
              if (failTeardown) throw new Error('Synthetic hosted-fields teardown failure');
            },
            submit: async () => {
              if (singleFlight && active) throw new Error('Hosted Fields payment is already in progress.');
              active = true;
              const response = deferred();
              const request = { response, order: null };
              providerCalls.push(request);
              try {
                request.order = await options.createOrder();
                return await response.promise;
              } finally {
                active = false;
              }
            },
          };
          providerHandles.push({ handle, handlers });
          return handle;
        },
      };
      const insert = window.document.head.insertBefore.bind(window.document.head);
      window.document.head.insertBefore = (element, reference) => {
        if (element.tagName !== 'SCRIPT' || !element.src.startsWith('https://www.paypal.com/sdk/js?')) {
          return insert(element, reference);
        }
        const namespace = element.getAttribute('data-namespace');
        window[namespace] = { HostedFields: hostedFields };
        element.removeAttribute('src');
        const result = insert(element, reference);
        queueMicrotask(() => element.dispatchEvent(new window.Event('load')));
        return result;
      };
      new Script(source, { filename: 'PaymentSDK.pinned.js' }).runInContext(vmContext);
      return { formRendered: () => providerHandles.length > 0 };
    },
  });
  const makeValid = async () => {
    const state = Object.fromEntries(['number', 'expirationDate', 'cvv'].map((name) => [
      name, { isValid: true, isEmpty: false },
    ]));
    const handle = providerHandles.at(-1);
    await handle.handlers.get('validityChange')({ emittedBy: 'number', fields: state });
  };
  await waitFor(() => providerHandles.at(-1).handlers.has('validityChange'), 'real SDK registers field events');
  await makeValid();
  return {
    ...dropin,
    providerCalls,
    graphql,
    makeValid,
    paymentOrders: () => paymentOrders,
    teardownCalls: () => teardownCalls,
  };
}
