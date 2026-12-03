import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

// Tests the `tap` counterexample in Payment/PlaceOrderGate.lean against the real
// checkout drop-in: change the email, then press Place Order straight away. Leaving
// the email field queues its save; does placeOrder go out before that save lands?
// placeOrder and payment writes are blocked at the network layer.
const origin = process.env.PAYMENT_PROBE_ORIGIN || 'http://localhost:3107';
assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname), 'Use an isolated local server');
const fixture = JSON.parse(await readFile(new URL('test/fixtures/products.json', import.meta.url), 'utf8'));
const config = JSON.parse(await readFile(new URL('../../config.json', import.meta.url), 'utf8'));
const core = new URL(config.public.default['commerce-core-endpoint']);
assert.equal(core.hostname, new URL(fixture.source).hostname, 'Re-review safety before changing backend');

const button = '.checkout-place-order__button';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  serviceWorkers: 'block',
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});
const page = await context.newPage();
const t0 = Date.now();
const events = [];
const mutationName = (body) => body.match(/mutation\s+(\w+)/)?.[1];

await context.route('**/*', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const body = request.postData() || '';
  if (url.pathname.startsWith('/.rum/')) {
    await route.abort();
    return;
  }
  if (/createPaymentOrder|placeOrder|createVaultCard|capturePayment/i.test(`${body} ${url.search}`)) {
    events.push({ ms: Date.now() - t0, sent: mutationName(body) || url.pathname, blocked: true });
    await route.abort();
    return;
  }
  const name = url.hostname === core.hostname && mutationName(body);
  if (name) {
    events.push({ ms: Date.now() - t0, sent: name, email: JSON.parse(body).variables?.email });
  }
  await route.continue();
});
page.on('response', (response) => {
  const name = mutationName(response.request().postData() || '');
  if (name) events.push({ ms: Date.now() - t0, done: name });
});

async function serverEmail() {
  return page.evaluate(async (endpoint) => {
    const { id } = JSON.parse(sessionStorage.getItem('DROPIN__CART__CART__DATA'));
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: `{ cart(cart_id: "${id}") { email } }` }),
    });
    return (await response.json()).data?.cart?.email;
  }, core.href);
}

async function fillCheckout() {
  const form = page.locator('form[name="selectedShippingAddress"]');
  await form.locator('select[name="countryCode"]').selectOption('US');
  await form.locator('select[name="region"] option', { hasText: 'Texas' }).waitFor({ state: 'attached' });
  await form.locator('select[name="region"]').selectOption({ label: 'Texas' });
  const fields = {
    firstName: 'Test',
    lastName: 'Guest',
    street: '100 Test Street',
    city: 'Austin',
    postcode: '78758',
    telephone: '2025550100',
  };
  await Object.entries(fields).reduce(
    (previous, [name, value]) => previous
      .then(() => form.locator(`input[name="${name}"]`).fill(value)),
    Promise.resolve(),
  );
  await page.locator('#customer-email').fill('old@example.com');
  await page.locator('#customer-email').blur();
  await page.locator('input[name="payment-method"][value="checkmo"]').locator('..').click();
  await page.waitForTimeout(4000);
}

async function acceptTerms() {
  const terms = page.locator('form[name="checkout-terms-and-conditions__form"] input[type="checkbox"]');
  if (!await terms.count()) return;
  await terms.first().evaluate((input) => { if (!input.checked) input.click(); });
  assert.ok(await terms.first().isChecked(), 'Terms not accepted');
}

// Records the button's state when the press starts and when the click lands.
async function watchButton() {
  await page.evaluate((selector) => {
    window.buttonLog = [];
    const target = document.querySelector(selector);
    ['touchstart', 'pointerdown', 'mousedown', 'touchend', 'pointerup', 'mouseup', 'click'].forEach((type) => {
      window.addEventListener(type, (event) => {
        if (!target.contains(event.target)) return;
        window.buttonLog.push({
          type,
          disabled: target.disabled,
          focus: document.activeElement?.id || document.activeElement?.tagName,
        });
      }, true);
    });
    new MutationObserver(() => {
      window.buttonLog.push({ type: 'render', disabled: target.disabled });
    }).observe(target, { attributes: true, attributeFilter: ['disabled'] });
  }, button);
}

async function changeEmailThenPress(email, press) {
  await acceptTerms();
  await page.locator('#customer-email').fill(email);
  const start = events.length;
  const pressedAt = Date.now() - t0;
  const cart = [];
  const poll = async () => {
    const ms = Date.now() - t0 - pressedAt;
    if (ms > 1500) return;
    cart.push({ ms, email: await serverEmail() });
    await poll();
  };
  await Promise.all([press(), poll()]);
  await page.waitForTimeout(3000);
  const trace = events.slice(start);
  const sentOrder = trace.find((event) => /place_?order/i.test(event.sent ?? ''));
  const saveStarted = trace.find((event) => event.sent === 'setGuestEmail');
  const saveDone = trace.find((event) => event.done === 'setGuestEmail');
  const directory = new URL('.artifacts/browser/', import.meta.url);
  await mkdir(directory, { recursive: true });
  return {
    pressedAt,
    button: await page.evaluate(() => window.buttonLog.splice(0)),
    trace,
    cartEmail: cart.filter((entry, i) => i === 0 || entry.email !== cart[i - 1].email),
    placeOrderBlocked: Boolean(sentOrder?.blocked),
    placeOrderBeforeEmailSaved: Boolean(
      sentOrder && saveStarted && saveDone && sentOrder.ms < saveDone.ms,
    ),
    serverEmailAfter: await serverEmail(),
  };
}

function assertHumanPressIsSafe(label, result, email) {
  assert.ok(
    result.trace.some((event) => event.sent === 'setGuestEmail'),
    `${label}: email change was not saved`,
  );
  assert.ok(
    result.trace.some((event) => event.done === 'setGuestEmail'),
    `${label}: email save did not complete`,
  );
  assert.ok(
    result.button.some((event) => event.type === 'render' && event.disabled),
    `${label}: Place Order did not disable during the email save`,
  );
  assert.equal(
    result.button.some((event) => event.type === 'click'),
    false,
    `${label}: the browser delivered a click to Place Order`,
  );
  assert.equal(
    result.placeOrderBlocked,
    false,
    `${label}: Place Order was sent while the email was saving`,
  );
  assert.equal(
    result.serverEmailAfter,
    email,
    `${label}: the changed email did not reach the cart`,
  );
}

function assertSameTaskRaceIsReproduced(result, email) {
  assert.equal(
    result.placeOrderBlocked,
    true,
    'Same-task interaction did not send a blocked Place Order request',
  );
  assert.equal(
    result.placeOrderBeforeEmailSaved,
    true,
    'Place Order was not sent before the email save completed',
  );
  assert.equal(
    result.serverEmailAfter,
    email,
    'The changed email did not eventually reach the cart',
  );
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
  await page.waitForSelector('#customer-email', { timeout: 30000 });
  await fillCheckout();
  report.setupEmail = await serverEmail();
  assert.equal(report.setupEmail, 'old@example.com', 'Unexpected initial cart email');
  await watchButton();
  report.tap = await changeEmailThenPress('tap@example.com', () => page.tap(button));
  assertHumanPressIsSafe('Touch tap', report.tap, 'tap@example.com');
  await page.screenshot({ path: new URL('.artifacts/browser/place-order-tap.png', import.meta.url).pathname });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(button, { timeout: 30000 });
  await page.waitForTimeout(4000);
  await watchButton();
  report.click = await changeEmailThenPress('click@example.com', () => page.click(button));
  assertHumanPressIsSafe('Mouse click', report.click, 'click@example.com');
  // Zero frames between leaving the field and the click: the model's `tap` trace.
  report.sameTask = await changeEmailThenPress('same-task@example.com', () => page.evaluate(
    (selector) => {
      const target = document.querySelector(selector);
      target.focus();
      target.click();
    },
    button,
  ));
  assertSameTaskRaceIsReproduced(report.sameTask, 'same-task@example.com');
  await page.screenshot({
    path: new URL('.artifacts/browser/place-order-same-task.png', import.meta.url).pathname,
  });
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  console.info(JSON.stringify(report, null, 2));
  await context.close().finally(() => browser.close());
}
