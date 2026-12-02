import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdir, mkdtemp, rm, writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { summarizeCampaign } from './campaign-report.mjs';
import { checkoutFieldIds } from './checkout-fuzz-policy.mjs';

const root = new URL('../../', import.meta.url);
const binary = fileURLToPath(new URL('node_modules/.bin/bombadil', root));
const specification = fileURLToPath(new URL('checkout-fuzz-specification.mjs', import.meta.url));
const phoneRejection = 'The shipping address contains invalid data: Invalid Phone Number.';

test('sign-out cart property detects a failed merge but permits a matching merge', async (context) => {
  const specificationPath = fileURLToPath(new URL('checkout-signout-specification.mjs', import.meta.url));
  const cases = [[], [{ expected: 2, actual: 1 }]];
  for (let index = 0; index < cases.length; index += 1) {
    const differences = cases[index];
    // eslint-disable-next-line no-await-in-loop
    const result = await runProbeFixture(context, {
      specificationPath,
      properties: ['signOutPreservesCustomerCart'],
      graphql: { data: {} },
      timeLimit: '5s',
      afterResponse: `sessionStorage.setItem('bombadil-signout-cart', ${JSON.stringify(
        JSON.stringify({ checked: true, differences }),
      )});`,
    });
    assert.equal(result.violations.includes('signOutPreservesCustomerCart'), differences.length > 0);
  }
});

// Serves a page that issues one GraphQL mutation after the probe is installed, answers it
// with `graphql` (an array is served in order, repeating the last), then runs
// `afterResponse` in the page. Returns the exit code, violations, `backend` snapshots and
// the GraphQL bodies the server `received`.
async function runProbeFixture(context, {
  graphql, markup = '', afterResponse = '', properties, path = '/',
  requestBody = 'mutation setShippingAddressOnCart { x }', timeLimit = '9s',
  specificationPath = specification, actionSource = '',
}) {
  const parent = new URL('.bombadil/', root);
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(`${fileURLToPath(parent)}probe-fixture-`);
  context.after(() => rm(directory, { recursive: true, force: true }));
  const spec = `${directory}/specification.mjs`;
  const trace = `${directory}/trace.bin`;
  const responses = [graphql].flat();
  const received = [];
  let served = 0;
  const server = createServer((request, response) => {
    if (request.url === '/graphql') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        received.push(body);
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify(responses[Math.min(served, responses.length - 1)]));
        served += 1;
      });
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(`<html><body>${markup}<script>
      setTimeout(async () => {
        const response = await fetch('/graphql', {
          method: 'POST',
          body: ${JSON.stringify(requestBody)},
        });
        const body = await response.json();
        ${afterResponse}
      }, 1500);
    </script></body></html>`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  context.after(() => new Promise((resolve) => { server.close(resolve); }));
  await writeFile(spec, `
    export { ${properties.join(', ')} } from ${JSON.stringify(specificationPath)};
    import { actions, registerCustomAction } from '@antithesishq/bombadil/browser';
    const pause = registerCustomAction('testPause', async (_document, window) => {
      await new Promise(resolve => window.setTimeout(resolve, 100));
    });
    ${actionSource || 'export const tick = actions(() => [pause()]);'}
  `);
  const result = await new Promise((resolve) => {
    const child = spawn(binary, [
      'browser', 'test', '--headless', '--time-limit', timeLimit, '--output-path', trace,
      `http://127.0.0.1:${server.address().port}${path}`, spec,
    ]);
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('close', (code) => resolve({ code, output }));
  });
  const inspection = spawnSync(binary, ['trace', trace, '--json'], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(inspection.status, 0, inspection.error?.message || inspection.stderr);
  const rows = inspection.stdout.trim().split('\n').map(JSON.parse);
  return {
    ...result,
    received,
    backend: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'backend')?.value),
    actionNames: rows.map((row) => row.metadata.action?.Custom?.name).filter(Boolean),
    violations: [...new Set(rows.flatMap((row) => row.metadata.violations.map((v) => v.name)))],
  };
}

const savedAddress = (id, city) => ({
  id,
  firstname: 'Saved',
  lastname: city,
  street: [`${id} Saved Street`],
  city,
  postcode: '78758',
  country_code: 'US',
  telephone: '2025550100',
  region: { region_code: 'TX' },
});
const asCartAddress = ({ id: _id, ...address }) => ({
  ...address, region: { code: 'TX' }, country: { code: 'US' }, company: null,
});
const book = [savedAddress(1, 'Austin'), savedAddress(2, 'Dallas')];
const baseline = JSON.stringify(book.map((address) => ({
  id: String(address.id),
  key: JSON.stringify(['Saved', address.lastname, `${address.id} Saved Street`, address.city,
    '78758', 'TX', 'US', '2025550100']),
})));

// Saved address 2 is selected for shipping; the server reports `onCart` and `addresses`.
async function checkSavedAddress(context, { onCart, addresses = book }) {
  const radio = (value) => `<label><input type="radio" name="selectedShippingAddress"
    value="${value}" ${value === '2' ? 'checked' : ''}> ${value}</label>`;
  const result = await runProbeFixture(context, {
    graphql: {
      data: {
        customer: { addresses },
        cart: {
          billing_address: asCartAddress(onCart),
          shipping_addresses: [asCartAddress(onCart)],
        },
      },
    },
    markup: `<div class="checkout__shipping-form">${['1', '2', '0'].map(radio).join('')}</div>
      <label><input type="checkbox" name="checkout-bill-to-shipping-address__checkbox" checked>
      Bill to shipping</label>
      <script>sessionStorage.setItem('bombadil-address-book', ${JSON.stringify(baseline)});</script>`,
    properties: ['selectedSavedAddressIsUsed', 'addressBookIsUnchanged'],
  });
  assert.ok(result.backend.some((value) => value?.addressBook), 'The fixture must observe the address book.');
  return result;
}

test('a selected saved address on the cart and an unchanged address book pass', {
  timeout: 40000,
}, async (context) => {
  const result = await checkSavedAddress(context, { onCart: book[1] });
  assert.equal(result.code, 0, result.output);
});

test('a different cart address than the selected saved one fails only that property', {
  timeout: 40000,
}, async (context) => {
  const result = await checkSavedAddress(context, { onCart: book[0] });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['selectedSavedAddressIsUsed']);
});

test('an address book that differs from the seeded one fails only that property', {
  timeout: 40000,
}, async (context) => {
  const result = await checkSavedAddress(context, {
    onCart: book[1], addresses: [...book, savedAddress(3, 'Houston')],
  });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['addressBookIsUnchanged']);
});

test('an address save that drops a stable "save in address book" tick fails', {
  timeout: 40000,
}, async (context) => {
  const result = await runProbeFixture(context, {
    graphql: { data: { ok: true } },
    requestBody: JSON.stringify({
      query: 'mutation setShippingAddressOnCart { x }',
      variables: { shippingAddress: { address: { city: 'Austin', save_in_address_book: false } } },
    }),
    markup: `<form class="checkout__shipping-form"><label>
      <input type="checkbox" name="saveAddressBook" checked> Save</label></form>`,
    properties: ['saveInAddressBookIsSent'],
  });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['saveInAddressBookIsSent']);
});

test('a shipping form shown for a virtual cart fails', {
  timeout: 40000,
}, async (context) => {
  const result = await runProbeFixture(context, {
    graphql: { data: { cart: { is_virtual: true } } },
    markup: `<script>history.replaceState(null, '', '/checkout');</script>
      <div class="checkout__shipping-form"><input id="shipping_firstname"></div>`,
    properties: ['shippingStepMatchesCart'],
  });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['shippingStepMatchesCart']);
});

const errorHint = '<div class="dropin-field__hint dropin-field__hint--error">Invalid phone</div>';

async function checkBackendFeedback(context, { showHint, staleHint }) {
  const result = await runProbeFixture(context, {
    graphql: { data: null, errors: [{ message: phoneRejection }] },
    markup: `<div class="dropin-field" id="field"><input id="shipping_telephone" value="abc">
      ${staleHint ? errorHint : ''}</div>`,
    afterResponse: `console.error('FetchError: ' + body.errors[0].message);
      ${showHint ? `document.getElementById('field').insertAdjacentHTML('beforeend', ${JSON.stringify(errorHint)});` : ''}`,
    properties: ['noConsoleErrors', 'backendErrorsAreShown'],
  });
  const observed = result.backend.some((value) => value?.errors.some((error) => (
    error.operation === 'setShippingAddressOnCart' && error.messages[0] === phoneRejection)));
  assert.ok(observed, 'The fixture must observe the backend error.');
  return result;
}

test('backend error superseded by an accepted save of the same operation passes', {
  timeout: 40000,
}, async (context) => {
  const result = await runProbeFixture(context, {
    graphql: [{ data: null, errors: [{ message: phoneRejection }] }, { data: { ok: true } }],
    afterResponse: `await fetch('/graphql', {
      method: 'POST',
      body: 'mutation setShippingAddressOnCart { y }',
    });`,
    properties: ['backendErrorsAreShown'],
  });
  assert.equal(result.code, 0, result.output);
  assert.ok(result.backend.some((value) => value?.errors.some((error) => error.superseded)));
});

const fixtureAddress = (city) => ({
  firstname: 'Test',
  lastname: 'Guest',
  street: ['100 Test Street'],
  city,
  postcode: '78758',
  region: { code: 'TX' },
  country: { code: 'US' },
  telephone: '2025550100',
  company: null,
});

async function checkBillingFollowsShipping(context, { billingCity, checked }) {
  const result = await runProbeFixture(context, {
    graphql: {
      data: {
        setShippingAddressesOnCart: {
          cart: {
            billing_address: { ...fixtureAddress(billingCity), company: '' },
            shipping_addresses: [fixtureAddress('Austin')],
          },
        },
      },
    },
    markup: `<label><input type="checkbox" name="checkout-bill-to-shipping-address__checkbox"
      ${checked ? 'checked' : ''}> Bill to shipping</label>`,
    properties: ['billingFollowsShipping'],
  });
  assert.ok(result.backend.some((value) => value?.addresses), 'The fixture must observe addresses.');
  return result;
}

test('checked bill-to-shipping with a different server billing address fails', {
  timeout: 40000,
}, async (context) => {
  const result = await checkBillingFollowsShipping(context, { billingCity: 'Dallas', checked: true });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['billingFollowsShipping']);
});

test('checked bill-to-shipping with matching server addresses passes, ignoring company', {
  timeout: 40000,
}, async (context) => {
  const result = await checkBillingFollowsShipping(context, { billingCity: 'Austin', checked: true });
  assert.equal(result.code, 0, result.output);
});

test('unchecked bill-to-shipping allows a different billing address', {
  timeout: 40000,
}, async (context) => {
  const result = await checkBillingFollowsShipping(context, { billingCity: 'Dallas', checked: false });
  assert.equal(result.code, 0, result.output);
});

// The server has saved flat rate ($15), check/money order and a $45 grand total.
async function checkCartSelections(context, {
  shipping, payment, total, extraMarkup = '',
}) {
  const radio = (name, value, checked) => `<label><input type="radio" name="${name}"
    value="${value}" ${checked ? 'checked' : ''}> ${value}</label>`;
  const result = await runProbeFixture(context, {
    graphql: {
      data: {
        setShippingMethodsOnCart: {
          cart: {
            prices: { grand_total: { value: 45, currency: 'USD' } },
            shipping_addresses: [{
              selected_shipping_method: {
                carrier_code: 'flatrate', method_code: 'flatrate', amount: { value: 15 },
              },
            }],
            selected_payment_method: { code: 'checkmo' },
          },
        },
      },
    },
    markup: `${['freeshipping - freeshipping', 'flatrate - flatrate']
      .map((value) => radio('shipping-method', value, value === shipping)).join('')
      + ['checkmo', 'banktransfer', 'purchaseorder'].map((value) => radio('payment-method', value, value === payment)).join('')
    }<div class="cart-order-summary__shipping"><span class="checkout-estimate-shipping__price">
        ${total === 45 ? '$15.00' : 'Free'}</span></div>
        <div class="cart-order-summary__total">Total $${total}.00</div>${extraMarkup}`,
    properties: ['selectedMethodsMatchServer', 'summaryMatchesServer'],
    // selectedMethodsMatchServer waits up to 10 seconds.
    timeLimit: '14s',
  });
  assert.ok(result.backend.some((value) => value?.cart?.payment), 'The fixture must observe the cart.');
  return result;
}

test('radios and summary that agree with the saved cart pass', {
  timeout: 40000,
}, async (context) => {
  const result = await checkCartSelections(context, {
    shipping: 'flatrate - flatrate', payment: 'checkmo', total: 45,
  });
  assert.equal(result.code, 0, result.output);
});

test('a checked method the server did not save fails only the method property', {
  timeout: 40000,
}, async (context) => {
  const result = await checkCartSelections(context, {
    shipping: 'flatrate - flatrate', payment: 'banktransfer', total: 45,
  });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['selectedMethodsMatchServer']);
});

test('purchase order is judged only once a reference number is entered', {
  timeout: 40000,
}, async (context) => {
  const blank = await checkCartSelections(context, {
    shipping: 'flatrate - flatrate',
    payment: 'purchaseorder',
    total: 45,
    extraMarkup: '<input id="reference-number" value=" ">',
  });
  assert.equal(blank.code, 0, blank.output);
  const entered = await checkCartSelections(context, {
    shipping: 'flatrate - flatrate',
    payment: 'purchaseorder',
    total: 45,
    extraMarkup: '<input id="reference-number" value="PO-1001">',
  });
  assert.equal(entered.code, 2, entered.output);
  assert.deepEqual(entered.violations, ['selectedMethodsMatchServer']);
});

test('a stale order summary fails only the summary property', {
  timeout: 40000,
}, async (context) => {
  const result = await checkCartSelections(context, {
    shipping: 'flatrate - flatrate', payment: 'checkmo', total: 30,
  });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['summaryMatchesServer']);
});

// The server cart has two ADB150 at $20, flat rate ($15), a $35 total and the synthetic
// address on 100 Test Street; the page shows `quantity` of them and `street` on a checkout
// whose Place order button is enabled or not.
async function checkRenderedCart(context, {
  quantity, street = '100 Test Street', buttonDisabled = false,
}) {
  const address = {
    firstname: 'Bombadil',
    lastname: 'Test',
    street: ['100 Test Street'],
    city: 'Austin',
    postcode: '78758',
    telephone: '2025550100',
    country: { code: 'US' },
    region: { code: 'TX', label: 'Texas' },
  };
  const input = (id, value) => `<input id="shipping_${id}" value="${value}" aria-required="true">`;
  const money = (value) => ({ value, currency: 'USD' });
  const result = await runProbeFixture(context, {
    path: '/checkout',
    requestBody: 'query GUEST_CART_QUERY { x }',
    graphql: {
      data: {
        cart: {
          prices: { grand_total: money(35), subtotal_excluding_tax: money(20) },
          itemsV2: {
            items: [{
              quantity: 2,
              product: { sku: 'ADB150' },
              prices: { row_total: money(20), total_item_discount: money(0) },
            }],
          },
          email: 'bombadil@example.invalid',
          shipping_addresses: [{
            ...address,
            selected_shipping_method: {
              carrier_code: 'flatrate', method_code: 'flatrate', amount: money(15),
            },
          }],
        },
      },
    },
    markup: `<div class="checkout__cart-summary"><div data-testid="cart-list">
        <div class="dropin-cart-item">
          <span data-testid="cart-list-item-sku">ADB150</span>
          <strong class="dropin-cart-item__quantity__number">${quantity}</strong>
          <div class="dropin-cart-item__row-total">
            <span class="dropin-price dropin-price--strikethrough">$99.00</span>
            <span class="dropin-price">$${quantity * 10}.00</span>
          </div>
        </div>
      </div></div>
      <div class="checkout__order-summary">
        <span data-testid="subtotal">$${quantity * 10}.00</span>
        <span class="checkout-estimate-shipping__price">$15.00</span>
        <div class="cart-order-summary__total">Total $${quantity * 10 + 15}.00</div>
      </div>
      <input id="customer-email" value="bombadil@example.invalid">
      <div class="checkout__shipping-form">
        ${input('firstname', 'Bombadil')}${input('lastname', 'Test')}${input('street', street)}
        ${input('city', 'Austin')}${input('postcode', '78758')}${input('telephone', '2025550100')}
        <select id="shipping_country_code"><option value="US" selected>United States</option></select>
        <select id="shipping_region"><option value="TX,57" selected>Texas</option></select>
      </div>
      <button class="checkout-place-order__button" ${buttonDisabled ? 'disabled' : ''}>Place order</button>`,
    properties: ['placeOrderReflectsServer'],
  });
  assert.ok(result.backend.some((value) => value?.cart?.items
    && value.inFlight === 0 && value.now - value.lastResponseAt >= 2000), 'The property must be judged.');
  return result;
}

test('a checkout that shows the server cart when Place order is usable passes', {
  timeout: 40000,
}, async (context) => {
  const result = await checkRenderedCart(context, { quantity: 2 });
  assert.equal(result.code, 0, result.output);
});

test('a stale line item and totals while Place order is usable fail', {
  timeout: 40000,
}, async (context) => {
  const result = await checkRenderedCart(context, { quantity: 1 });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['placeOrderReflectsServer']);
});

test('a valid address form the server did not save while Place order is usable fails', {
  timeout: 40000,
}, async (context) => {
  const result = await checkRenderedCart(context, { quantity: 2, street: '101 Test Street' });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['placeOrderReflectsServer']);
});

test('an address form with an empty required field is not judged', {
  timeout: 40000,
}, async (context) => {
  const result = await checkRenderedCart(context, { quantity: 2, street: '' });
  assert.equal(result.code, 0, result.output);
});

test('a stale checkout is not judged while Place order is disabled', {
  timeout: 40000,
}, async (context) => {
  const result = await checkRenderedCart(context, { quantity: 1, buttonDisabled: true });
  assert.equal(result.code, 0, result.output);
});

// The shopper sees new@example.invalid. The page saves it (the server answers with
// `cartEmail`) and issues an order request either after the save's response (`concurrent`
// false) or in the same tick as the save, as the drop-in does when Place order is clicked
// right after editing the email.
async function checkEmailRace(context, { concurrent, cartEmail = 'new@example.invalid' }) {
  const save = 'mutation setGuestEmail { setGuestEmailOnCart { cart { email } } }';
  const order = 'mutation placeOrder { placeOrder { orderV2 { number } } }';
  const result = await runProbeFixture(context, {
    path: '/checkout',
    requestBody: concurrent ? 'query GUEST_CART_QUERY { x }' : save,
    graphql: { data: { setGuestEmailOnCart: { cart: { email: cartEmail, is_virtual: false } } } },
    markup: '<input id="customer-email" type="email" value="new@example.invalid">',
    afterResponse: concurrent
      ? `fetch('/graphql', { method: 'POST', body: ${JSON.stringify(save)} });
        await fetch('/graphql', { method: 'POST', body: ${JSON.stringify(order)} });`
      : `await fetch('/graphql', { method: 'POST', body: ${JSON.stringify(order)} });`,
    properties: ['placeOrderUsesShownEmail'],
  });
  assert.ok(result.backend.some((value) => value?.blockedOrderCount === 1), 'The order must be blocked.');
  assert.ok(result.received.length > 0);
  assert.ok(result.received.every((body) => !/placeOrder/i.test(body)), 'No order may reach the server.');
  return result;
}

test('an order request issued after the email save settled passes and is never sent', {
  timeout: 40000,
}, async (context) => {
  const result = await checkEmailRace(context, { concurrent: false });
  assert.equal(result.code, 0, result.output);
});

test('an order request issued while the email save is in flight fails', {
  timeout: 40000,
}, async (context) => {
  const result = await checkEmailRace(context, { concurrent: true });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['placeOrderUsesShownEmail']);
});

test('an order request after the server kept another email fails', {
  timeout: 40000,
}, async (context) => {
  const result = await checkEmailRace(context, {
    concurrent: false, cartEmail: 'bombadil-checkout@example.invalid',
  });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['placeOrderUsesShownEmail']);
});

async function checkCheckoutOrderRace(context, { street = '100 Test Street', pending = false, payment = 'checkmo' }) {
  const saved = {
    firstname: 'Bombadil',
    lastname: 'Test',
    street: ['100 Test Street'],
    city: 'Austin',
    postcode: '78758',
    telephone: '2025550100',
    country: { code: 'US' },
    region: { code: 'TX', label: 'Texas' },
  };
  const input = (id, value) => `<input id="shipping_${id}" value="${value}" aria-required="true">`;
  const save = 'mutation setShippingAddressesOnCart { x }';
  const order = 'mutation placeOrder { placeOrder { orderV2 { number } } }';
  const serverCart = (address) => ({
    data: {
      cart: {
        shipping_addresses: [{
          ...address,
          selected_shipping_method: {
            carrier_code: 'flatrate', method_code: 'flatrate',
          },
        }],
        selected_payment_method: { code: 'checkmo' },
      },
    },
  });
  const result = await runProbeFixture(context, {
    path: '/checkout',
    requestBody: 'query GUEST_CART_QUERY { x }',
    graphql: pending ? [serverCart(saved), serverCart({ ...saved, street: ['101 Test Street'] })]
      : serverCart(saved),
    markup: `<div class="checkout__shipping-form">
      ${input('firstname', 'Bombadil')}${input('lastname', 'Test')}${input('street', street)}
      ${input('city', 'Austin')}${input('postcode', '78758')}${input('telephone', '2025550100')}
      <select id="shipping_country_code"><option value="US">United States</option></select>
      <select id="shipping_region"><option value="TX,57">Texas</option></select></div>
      <input type="radio" name="shipping-method" value="flatrate - flatrate" checked>
      <input type="radio" name="payment-method" value="${payment}" checked>`,
    afterResponse: `${pending ? `fetch('/graphql', { method: 'POST', body: ${JSON.stringify(save)} });` : ''}
      await fetch('/graphql', { method: 'POST', body: ${JSON.stringify(order)} });`,
    properties: ['placeOrderUsesShownCheckout'],
    timeLimit: '6s',
  });
  assert.ok(result.backend.some((value) => value?.blockedOrderCount === 1), 'The order must be blocked.');
  assert.ok(result.received.every((body) => !/placeOrder/i.test(body)), 'No order may reach the server.');
  return result;
}

test('checkout order race accepts matching address and methods', async (context) => {
  const result = await checkCheckoutOrderRace(context, {});
  assert.deepEqual(result.violations, []);
});

test('checkout order race detects a stale address or method', async (context) => {
  for (let index = 0; index < 2; index += 1) {
    // eslint-disable-next-line no-await-in-loop
    const result = await checkCheckoutOrderRace(context, index === 0
      ? { street: '101 Test Street' } : { payment: 'banktransfer' });
    assert.deepEqual(result.violations, ['placeOrderUsesShownCheckout']);
  }
});

test('checkout order race detects an in-flight address save', async (context) => {
  const result = await checkCheckoutOrderRace(context, { pending: true });
  assert.deepEqual(result.violations, ['placeOrderUsesShownCheckout']);
  const orders = result.backend.flatMap((entry) => entry?.blockedOrders || []);
  assert.ok(orders.some((order) => order.cart.shippingAddress?.street[0] === '100 Test Street'));
  assert.ok(result.backend.some((entry) => entry?.cart?.shippingAddress?.value?.street[0] === '101 Test Street'));
});

test('address race action edits the form and blocks the resulting order', async (context) => {
  const actionModule = fileURLToPath(new URL('checkout-race-actions.mjs', import.meta.url));
  const order = 'mutation placeOrder { placeOrder { orderV2 { number } } }';
  const result = await runProbeFixture(context, {
    path: '/checkout',
    requestBody: 'query GUEST_CART_QUERY { x }',
    graphql: {
      data: {
        cart: {
          shipping_addresses: [{
            firstname: 'Bombadil',
            lastname: 'Test',
            street: ['100 Test Street'],
            city: 'Austin',
            postcode: '78758',
            telephone: '2025550100',
            country: { code: 'US' },
            region: { code: 'TX', label: 'Texas' },
          }],
        },
      },
    },
    markup: `<div class="checkout__shipping-form">
      <input id="shipping_firstname" value="Bombadil">
      <input id="shipping_lastname" value="Test">
      <input id="shipping_street" value="100 Test Street">
      <input id="shipping_city" value="Austin">
      <input id="shipping_postcode" value="78758">
      <input id="shipping_telephone" value="2025550100">
      <select id="shipping_country_code"><option value="US">United States</option></select>
      <select id="shipping_region"><option value="TX,57">Texas</option></select></div>
      <input type="radio" name="payment-method" value="checkmo" checked>
      <button type="button" class="checkout-place-order__button">Place order</button>`,
    afterResponse: `document.querySelector('.checkout-place-order__button').onclick = () => {
      sessionStorage.setItem('fixture-fired', 'true');
      fetch('/graphql', { method: 'POST', body: ${JSON.stringify(order)} });
    };
    sessionStorage.setItem('fixture-ready', 'true');`,
    properties: ['placeOrderUsesShownCheckout'],
    actionSource: `
      import { extract } from '@antithesishq/bombadil/browser';
      import { checkoutThenPlaceOrder } from ${JSON.stringify(actionModule)};
      const state = extract(({ window }) => ({
        ready: !!window.sessionStorage.getItem('fixture-ready'),
        fired: !!window.sessionStorage.getItem('fixture-fired'),
      }));
      export const tick = actions(() => state.current.ready && !state.current.fired
        ? [checkoutThenPlaceOrder('address', 'shipping_street', '101 Test Street', 0)]
        : [pause()]);
    `,
    timeLimit: '6s',
  });
  assert.ok(result.actionNames.includes('fuzzCheckoutThenPlaceOrder'));
  const blocked = result.backend.flatMap((entry) => entry?.blockedOrders || []);
  assert.ok(blocked.some((entry) => entry.kind === 'address'
    && entry.form.shipping.street[0] === '101 Test Street'));
  assert.deepEqual(result.violations, ['placeOrderUsesShownCheckout']);
  assert.ok(result.received.every((body) => !/placeOrder/i.test(body)));
});

test('backend error without visible feedback fails only the feedback property', {
  timeout: 40000,
}, async (context) => {
  const result = await checkBackendFeedback(context, { showHint: false, staleHint: false });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['backendErrorsAreShown']);
});

test('backend error followed by visible feedback passes', {
  timeout: 40000,
}, async (context) => {
  const result = await checkBackendFeedback(context, { showHint: true, staleHint: false });
  assert.equal(result.code, 0, result.output);
});

test('error UI already visible before the backend error does not count as feedback', {
  timeout: 40000,
}, async (context) => {
  const result = await checkBackendFeedback(context, { showHint: false, staleHint: true });
  assert.equal(result.code, 2, result.output);
  assert.deepEqual(result.violations, ['backendErrorsAreShown']);
});

test('real fuzz campaign mutates checkout in isolated browser profiles without submitting forms', {
  timeout: 45000,
}, async (context) => {
  const parent = new URL('.bombadil/', root);
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(`${fileURLToPath(parent)}fuzz-fixture-`);
  context.after(() => rm(directory, { recursive: true, force: true }));
  const cart = { totalQuantity: 1, items: [{ uid: 'fixture-item', quantity: 1 }] };
  let submissions = 0;
  let backendRequests = 0;
  const server = createServer((request, response) => {
    if (request.method !== 'GET') submissions += 1;
    if (request.url === '/graphql' || request.url.includes('/scripts/')) backendRequests += 1;
    const checkout = request.url === '/checkout';
    const fields = checkoutFieldIds.map((id) => `<input id="${id}" value="Test">`).join('');
    response.setHeader('Content-Type', 'text/html');
    response.end(`<html><head><title>Fixture</title></head><body>
      <main><div class="${checkout ? 'commerce-checkout' : 'commerce-cart'}" data-block-status="loaded">
      ${checkout ? `<form method="post" action="/unexpected-submission">${fields}
        <label><input type="checkbox" name="checkout-bill-to-shipping-address__checkbox" checked>
        Same billing address</label>
        <div class="checkout__terms-and-conditions">
          <label><input type="checkbox" name="default">Terms</label>
        </div>
        <select id="shipping_region"><option value="TX,57">Texas</option>
        <option value="CA,12">California</option></select>
        <button type="submit" class="checkout-place-order__button">Place order</button>
      </form>` : '<div class="cart__list">Fixture item</div>'}
      </div></main>
      <script>
        sessionStorage.setItem('DROPIN__CART__CART__DATA', ${JSON.stringify(JSON.stringify(cart))});
        sessionStorage.setItem('bombadil-checkout-prepared', String(Date.now()));
        sessionStorage.setItem('bombadil-checkout-seeded', 'true');
        document.addEventListener('submit', () => { console.error('Unexpected form submission'); });
      </script>
    </body></html>`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  context.after(() => new Promise((resolve) => { server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const args = [
    'browser', 'fuzz', '--headless', '--parallelism', '1',
    '--time-limit-fuzz', '12s', '--time-limit-run', '5s',
    '--output-path', `${directory}/trace.bin`,
    '--allow-url', `${origin}/cart`, '--allow-url', `${origin}/checkout`,
    `${origin}/checkout`, specification,
  ];
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  context.after(() => { if (child.exitCode === null) child.kill('SIGTERM'); });
  let output = '';
  child.stdout.on('data', (data) => { output = (output + data.toString()).slice(-8000); });
  child.stderr.on('data', (data) => { output = (output + data.toString()).slice(-8000); });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  assert.equal(code, 0, output);
  const summary = await summarizeCampaign(pathToFileURL(`${directory}/`));
  assert.ok(summary.runs >= 2, 'The fixture must exercise multiple native runs.');
  assert.ok(summary.uniqueInputs > 1, 'Real traces must contain distinct field/value pairs.');
  assert.ok(summary.exploredRuns > 0);
  assert.equal(summary.inspectionErrors.length, 0);
  assert.equal(summary.violations.length, 0);
  assert.equal(summary.orderAttempts, 0);
  assert.equal(summary.ordersObserved, 0);
  assert.deepEqual(summary.forbiddenPaths, []);
  assert.equal(submissions, 0);
  assert.equal(backendRequests, 0);
});
