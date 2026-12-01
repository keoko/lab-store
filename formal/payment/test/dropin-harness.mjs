/* eslint-disable max-classes-per-file */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { SourceTextModule } from 'node:vm';
import { BroadcastChannel } from 'node:worker_threads';
import {
  JSDOM, ResourceLoader, VirtualConsole,
} from 'jsdom';
import { deferred } from './harness.mjs';

const dropins = new URL('../../../scripts/__dropins__/', import.meta.url);
const sourceCache = new Map();
const fields = ['number', 'expirationDate', 'cvv'];

export async function waitFor(condition, message, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (!condition() && Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  assert.ok(condition(), message);
}

export function track(promise) {
  const result = { status: 'pending', value: undefined };
  result.done = promise.then(
    (value) => { Object.assign(result, { status: 'fulfilled', value }); },
    (value) => { Object.assign(result, { status: 'rejected', value }); },
  );
  return result;
}

export async function paymentDropin(context, {
  initialize = true, mount = true, setupExternalSDK,
} = {}) {
  const blockedRequests = [];
  const logs = [];
  const channels = new Set();
  const isolation = randomUUID();
  const instances = [];
  const submissions = [];
  const renders = [];
  const focused = [];
  const loaded = new Map();
  let valid = true;
  let removed = false;
  let container;
  let tornDown = 0;

  const block = (url) => {
    blockedRequests.push(String(url));
    throw new Error(`Network disabled in payment experiment: ${url}`);
  };
  class OfflineResources extends ResourceLoader {
    // eslint-disable-next-line class-methods-use-this
    async fetch(url) { return block(url); }
  }
  class IsolatedChannel extends BroadcastChannel {
    constructor(name) {
      super(`${isolation}:${name}`);
      channels.add(this);
    }

    close() {
      channels.delete(this);
      super.close();
    }
  }
  const virtualConsole = new VirtualConsole();
  ['error', 'warn', 'jsdomError'].forEach((kind) => {
    virtualConsole.on(kind, (...args) => logs.push({ kind, args }));
  });
  const dom = new JSDOM('<!doctype html><html><head></head><body><main></main></body></html>', {
    url: 'http://localhost:3000/checkout',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    resources: new OfflineResources(),
    virtualConsole,
  });
  const { window } = dom;
  window.BroadcastChannel = IsolatedChannel;
  window.structuredClone = structuredClone;
  window.fetch = async (url) => block(url);
  window.XMLHttpRequest = class {
    constructor() { block('XMLHttpRequest'); }
  };
  window.WebSocket = class {
    constructor(url) { block(url); }
  };
  window.navigator.sendBeacon = (url) => block(url);

  const formState = () => Object.fromEntries(fields.map((field) => [
    field, { isValid: valid === true || (valid !== field && valid !== false), isEmpty: false },
  ]));
  window.PaymentServicesSDK = class {
    constructor(options) {
      this.options = options;
      this.location = null;
      instances.push(this);
      this.Payment = {
        init: async ({ location }) => { this.location = location; },
        ApplePay: { isAvailable: () => false },
        GooglePay: { isAvailable: () => false },
        PayPalButtons: { isAvailable: () => false },
        CreditCard: {
          isAvailable: () => true,
          render: async (optionsForForm) => {
            renders.push(optionsForForm);
            const form = {
              getFormState: formState,
              focusField: (field) => { focused.push(field); },
              getEligibleCards: () => [{ code: 'visa' }],
              isVaultEnabled: () => false,
              teardown: async () => { tornDown += 1; },
              submit: () => {
                const transport = deferred();
                const request = {
                  options: optionsForForm,
                  resolveTransport: transport.resolve,
                  rejectTransport: transport.reject,
                  success: () => {
                    optionsForForm.onSuccess({ id: 'synthetic-payment-order' });
                    transport.resolve();
                  },
                  error: (error) => {
                    optionsForForm.onError(error);
                    transport.reject(error);
                  },
                };
                submissions.push(request);
                return transport.promise;
              },
            };
            await optionsForForm.onRender(form);
            return form;
          },
        },
      };
    }
  };

  const vmContext = dom.getInternalVMContext();
  const external = setupExternalSDK ? await setupExternalSDK({ window, vmContext, logs }) : null;
  const load = (url) => {
    if (!url.href.startsWith(dropins.href) || !url.pathname.endsWith('.js')) {
      throw new Error(`Only installed drop-in modules may be imported: ${url.href}`);
    }
    if (!loaded.has(url.href)) {
      if (!sourceCache.has(url.href)) sourceCache.set(url.href, readFile(url, 'utf8'));
      loaded.set(url.href, sourceCache.get(url.href).then((text) => new SourceTextModule(text, {
        context: vmContext,
        identifier: url.href,
        initializeImportMeta: (meta) => { meta.url = url.href; },
      })));
    }
    return loaded.get(url.href);
  };
  const evaluate = async (path) => {
    const module = await load(new URL(path, dropins));
    if (module.status === 'unlinked') {
      await module.link((specifier, parent) => load(specifier.startsWith('@dropins/')
        ? new URL(specifier.slice('@dropins/'.length), dropins)
        : new URL(specifier, parent.identifier)));
    }
    if (module.status !== 'evaluated') await module.evaluate();
    return module.namespace;
  };
  const unmount = () => {
    if (!removed && container) {
      container.remove();
      removed = true;
    }
  };
  context.after(() => {
    unmount();
    channels.forEach((channel) => channel.close());
    window.close();
    assert.deepEqual(blockedRequests, [], 'the isolated drop-in must not attempt network access');
  });

  const api = await evaluate('storefront-payment-services/api.js');
  const { events } = await evaluate('tools/event-bus.js');
  const config = JSON.parse(await readFile(new URL('../../../config.json', import.meta.url), 'utf8'));
  const settings = config.public.default;
  const fixture = JSON.parse(await readFile(new URL('fixtures/products.json', import.meta.url), 'utf8'));
  const cart = {
    id: 'formal-synthetic-cart',
    isGuest: true,
    items: [{ ...fixture.products[0], quantity: 1 }],
    selectedPaymentMethod: { code: api.PaymentMethodCode.CREDIT_CARD },
  };
  events.emit('cart/data', cart);
  events.emit('checkout/initialized', cart);
  events.emit('locale', 'en_US');

  if (initialize) {
    const { initializers } = await evaluate('tools/initializer.js');
    await initializers.mountImmediately(api.initialize, {
      apiUrl: settings['commerce-core-endpoint'] || settings['commerce-endpoint'],
      storeViewCode: settings.headers.all.Store,
      getCustomerToken: () => null,
    });
    await waitFor(
      () => events.lastPayload('payment-services/initialized/product-detail'),
      'the real drop-in must initialize both SDK locations',
    );
  }
  if (mount) {
    const { default: CreditCard } = await evaluate('storefront-payment-services/containers/CreditCard.js');
    const { render } = await evaluate('storefront-payment-services/render.js');
    const root = window.document.createElement('div');
    window.document.querySelector('main').append(root);
    container = await render.render(CreditCard)(root);
    await waitFor(
      () => (external ? external.formRendered() : renders.length > 0),
      'the real CreditCard container must render SDK fields',
    );
    await waitFor(
      () => window.document.querySelector('#CHECKOUT-card-container #number'),
      'real hosted-field mount points must be present in the DOM',
    );
  }
  return {
    api,
    events,
    window,
    cart,
    instances,
    submissions,
    renders,
    focused,
    logs,
    external,
    blockedRequests,
    loadedModules: () => [...loaded.keys()].map((path) => path.slice(dropins.href.length)),
    setValidity: (value) => { valid = value; },
    unmount,
    tornDown: () => tornDown,
  };
}
