import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Reproduces the effect-lag counterexample in Payment/BillToShipping.lean against
// the real checkout drop-in: a shipping save that fires in the same task as a
// "bill to shipping" click is sent as shipping-only.
const origin = process.env.PAYMENT_PROBE_ORIGIN || 'http://localhost:3107';
assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname), 'Use an isolated local server');
const fixture = JSON.parse(await readFile(new URL('test/fixtures/products.json', import.meta.url), 'utf8'));
const config = JSON.parse(await readFile(new URL('../../config.json', import.meta.url), 'utf8'));
const core = new URL(config.public.default['commerce-core-endpoint']);
assert.equal(core.hostname, new URL(fixture.source).hostname, 'Re-review safety before changing backend');

const address = (city) => ({
  firstName: 'Test',
  lastName: 'Guest',
  street: ['100 Test Street'],
  city,
  postcode: '78758',
  region: 'TX',
  regionId: 57,
  countryCode: 'US',
  telephone: '2025550100',
});
const checkbox = 'input[name="checkout-bill-to-shipping-address__checkbox"]';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const page = await context.newPage();
const mutations = [];
const blocked = [];
await context.route('**/*', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const body = request.postData() || '';
  if (url.pathname.startsWith('/.rum/')
    || /createPaymentOrder|placeOrder|createVaultCard|capturePayment/i.test(`${body} ${url.search}`)) {
    if (!url.pathname.startsWith('/.rum/')) blocked.push(body.match(/mutation\s+(\w+)/)?.[1] || url.pathname);
    await route.abort();
    return;
  }
  if (url.hostname === core.hostname && body) {
    const name = body.match(/mutation\s+(\w+)/)?.[1];
    if (name) {
      const vars = JSON.parse(body).variables || {};
      mutations.push(vars.billingAddress ? `${name} ${JSON.stringify(vars.billingAddress)}` : name);
    }
  }
  await route.continue();
});

const responses = [];
page.on('response', async (response) => {
  const body = response.request().postData() || '';
  const name = body.match(/mutation\s+(\w+)/)?.[1];
  if (!name) return;
  const json = await response.json().catch(() => null);
  responses.push({
    name,
    errors: json?.errors?.map((error) => error.message),
    billing: JSON.stringify(json?.data ?? {}).match(/"billing_address":\{[^}]*?"city":"(\w+)"/)?.[1],
    sameAsBilling: JSON.stringify(json?.data ?? {}).match(/"same_as_billing":(\w+)/)?.[1],
  });
});

async function api() {
  return page.evaluateHandle(() => import(
    new URL('/scripts/__dropins__/storefront-checkout/api.js', window.location.origin).href
  ));
}

async function serverAddresses() {
  return page.evaluate(async (endpoint) => {
    const { id } = JSON.parse(sessionStorage.getItem('DROPIN__CART__CART__DATA'));
    const query = `{ cart(cart_id: "${id}") {
      billing_address { city } shipping_addresses { city } } }`;
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query }),
    });
    const json = await response.json();
    if (!json.data?.cart) return json;
    const { cart } = json.data;
    return { billing: cart.billing_address?.city, shipping: cart.shipping_addresses[0]?.city };
  }, core.href);
}

async function settle() {
  // Records each checkbox change over four seconds.
  const timeline = await page.evaluate((selector) => new Promise((resolve) => {
    const changes = [];
    const start = Date.now();
    const timer = setInterval(() => {
      const checked = document.querySelector(selector)?.checked;
      if (changes.at(-1)?.checked !== checked) changes.push({ ms: Date.now() - start, checked });
      if (Date.now() - start > 4000) {
        clearInterval(timer);
        resolve(changes);
      }
    }, 50);
  }), checkbox);
  return {
    timeline,
    published: await page.evaluate(() => window.published ?? null),
    ui: await page.evaluate(() => {
      const form = document.querySelector('.checkout__billing-form');
      return {
        checkboxError: document.querySelector('.checkout-bill-to-shipping-address')
          ?.parentElement?.innerText.replace(/\s+/g, ' ').trim(),
        billingFormVisible: Boolean(form?.offsetParent),
        billingCity: form?.querySelector('input[name="city"]')?.value ?? null,
      };
    }),
    checked: await page.locator(checkbox).isChecked(),
    server: await serverAddresses(),
  };
}

// Tick the box, then save shipping `gapMs` later (0 = same task, as when the
// shipping form's debounce timer fires right after the click).
// Captures the shipping form through the billing form, which includes the checkbox.
async function screenshot(name) {
  const directory = new URL('.artifacts/browser/', import.meta.url);
  await mkdir(directory, { recursive: true });
  const box = await page.evaluate(() => {
    const top = document.querySelector('.checkout__shipping-form')?.getBoundingClientRect();
    const bottom = document.querySelector('.checkout__billing-form')?.getBoundingClientRect();
    const toggle = document.querySelector('.checkout-bill-to-shipping-address')
      ?.getBoundingClientRect();
    const start = (top?.bottom ?? toggle.top) - 120 + window.scrollY;
    return {
      x: 0,
      y: Math.max(0, start),
      width: document.documentElement.clientWidth,
      height: Math.max(toggle.bottom, bottom?.top ?? 0) + 320 + window.scrollY - start,
    };
  });
  await page.screenshot({ path: new URL(name, directory).pathname, clip: box, fullPage: true });
}

async function tickThenSave(city, gapMs) {
  await page.evaluate((selector) => {
    const input = document.querySelector(selector);
    if (input.checked) input.click();
  }, checkbox);
  await page.waitForTimeout(1500);
  const before = await page.locator(checkbox).isChecked();
  const start = mutations.length;
  const responseStart = responses.length;
  const handle = await api();
  const afterClick = await page.evaluate(async ({
    module, selector, input, gap,
  }) => {
    const bus = new URL('/scripts/__dropins__/tools/event-bus.js', window.location.origin);
    const { events } = await import(bus.href);
    const read = () => events.lastPayload('checkout/values')?.isBillToShipping;
    const t0 = performance.now();
    window.published = [{ ms: 0, value: read() }];
    const timer = setInterval(() => {
      const value = read();
      if (window.published.at(-1).value !== value) {
        window.published.push({ ms: Math.round(performance.now() - t0), value });
      }
    }, 5);
    setTimeout(() => clearInterval(timer), 4000);
    document.querySelector(selector).click();
    const { checked } = document.querySelector(selector);
    if (gap) await new Promise((resolve) => { setTimeout(resolve, gap); });
    window.published.push({ ms: Math.round(performance.now() - t0), value: read(), save: true });
    await module.setShippingAddress({ address: input });
    return checked;
  }, {
    module: handle, selector: checkbox, input: address(city), gap: gapMs,
  });
  const result = await settle();
  return {
    gapMs,
    shipTo: city,
    before,
    afterClick,
    mutations: mutations.slice(start),
    responses: responses.slice(responseStart),
    ...result,
  };
}

// The same race driven only through the UI: with a controlled clock, the shopper
// types a new city and ticks the box in the last frame before the shipping form's
// one-second save timer fires. Then they click Place Order; placeOrder is blocked
// at the network layer.
async function uiRaceThenPlaceOrder() {
  const form = page.locator('form[name="selectedShippingAddress"]');
  const fields = {
    firstName: 'Test',
    lastName: 'Guest',
    street: '100 Test Street',
    city: 'Austin',
    postcode: '78758',
    telephone: '2025550100',
  };
  await form.locator('select[name="countryCode"]').selectOption('US');
  await form.locator('select[name="region"] option', { hasText: 'Texas' }).waitFor({ state: 'attached' });
  await form.locator('select[name="region"]').selectOption({ label: 'Texas' });
  await Object.entries(fields).reduce(
    (previous, [name, value]) => previous
      .then(() => form.locator(`input[name="${name}"]`).fill(value)),
    Promise.resolve(),
  );
  await page.locator('#customer-email').fill('billing-race@example.com');
  await page.locator('input[name="payment-method"][value="checkmo"]').locator('..').click();
  const terms = page.locator('form[name="checkout-terms-and-conditions__form"] input[type="checkbox"]');
  if (await terms.count()) {
    await terms.first().evaluate((input) => { if (!input.checked) input.click(); });
  }
  await page.waitForTimeout(3000);
  const setup = await serverAddresses();
  await page.evaluate((selector) => document.querySelector(selector).click(), checkbox);
  await page.waitForTimeout(2000);
  const start = mutations.length;
  await page.clock.install();
  await form.locator('input[name="city"]').fill('Dallas');
  await page.clock.runFor(990);
  const disabledAtClick = await page.evaluate((selector) => {
    const input = document.querySelector(selector);
    const { disabled } = input;
    input.click();
    return disabled;
  }, checkbox);
  await page.clock.runFor(12);
  await page.clock.resume();
  await page.waitForTimeout(5000);
  const race = {
    disabledAtClick,
    checked: await page.locator(checkbox).isChecked(),
    mutations: mutations.slice(start),
    server: await serverAddresses(),
  };
  await page.locator('.checkout-place-order__button').click();
  await page.waitForTimeout(3000);
  await screenshot('billing-place-order.png');
  return {
    setup,
    race,
    placeOrderSent: blocked.includes('placeOrder'),
    serverAtPlaceOrder: await serverAddresses(),
  };
}

const report = { sku: fixture.products[0].sku };
try {
  await page.goto(`${origin}/cart`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(
    () => document.querySelector('.commerce-cart')?.dataset.blockStatus === 'loaded',
    null,
    { timeout: 30000 },
  );
  await page.evaluate(async (sku) => {
    const cart = await import(new URL('/scripts/__dropins__/storefront-cart/api.js', window.location.origin).href);
    await cart.addProductsToCart([{ sku, quantity: 1 }]);
  }, report.sku);
  await page.goto(`${origin}/checkout`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector(checkbox, { state: 'attached', timeout: 30000 });
  const handle = await api();
  await page.evaluate(({ module, input }) => module.setShippingAddress({ address: input }), {
    module: handle, input: address('Austin'),
  });
  report.initial = await settle();
  report.control = await tickThenSave('Houston', 500);
  await screenshot('billing-control.png');
  report.race = await tickThenSave('Dallas', 0);
  await screenshot('billing-race.png');
  report.uiRace = await uiRaceThenPlaceOrder();
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  console.info(JSON.stringify(report, null, 2));
  await context.close().finally(() => browser.close());
}
