import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = process.env.PAYMENT_PROBE_ORIGIN || 'http://localhost:3107';
assert.ok(['localhost', '127.0.0.1'].includes(new URL(origin).hostname), 'Use an isolated local server');
const directory = new URL('.artifacts/browser/', import.meta.url);
await mkdir(directory, { recursive: true });
const fixture = JSON.parse(await readFile(new URL('test/fixtures/products.json', import.meta.url), 'utf8'));
const config = JSON.parse(await readFile(new URL('../../config.json', import.meta.url), 'utf8'));
const core = new URL(config.public.default['commerce-core-endpoint']);
assert.equal(core.hostname, new URL(fixture.source).hostname, 'Re-review safety before changing backend');

async function saved(name) {
  try {
    return JSON.parse(await readFile(new URL(name, directory), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

const report = {
  backend: core.origin,
  sku: fixture.products[0].sku,
  seeded: false,
  operations: [],
  blocked: [],
  providerRequests: [],
  errors: [],
  cardDataEntered: false,
};
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({
  serviceWorkers: 'block',
  storageState: await saved('storage.json'),
});
const page = await context.newPage();
const session = await saved('session.json');
if (session) {
  await context.addInitScript((values) => {
    if (window.location.origin === values.origin) {
      Object.entries(values.storage).forEach(([key, value]) => {
        window.sessionStorage.setItem(key, value);
      });
    }
  }, session);
}
page.on('pageerror', (error) => { report.errors.push(error.message.slice(0, 200)); });
await context.route('**/*', async (route) => {
  const request = route.request();
  const url = new URL(request.url());
  const body = request.postData() || '';
  const text = `${body} ${url.search}`;
  if (url.pathname.startsWith('/.rum/')) {
    await route.abort();
    return;
  }
  if (/createPaymentOrder|placeOrder|createVaultCard|capturePayment|refundPayment|syncPaymentOrder/i.test(text)) {
    report.blocked.push({ host: url.hostname, path: url.pathname, reason: 'payment/order write' });
    await route.abort();
    return;
  }
  if (url.hostname === core.hostname && url.pathname === core.pathname) {
    let query;
    try {
      query = body ? JSON.parse(body).query : url.searchParams.get('query');
    } catch {
      report.blocked.push({ host: url.hostname, path: url.pathname, reason: 'unreadable GraphQL' });
      await route.abort();
      return;
    }
    const operation = query?.match(/\b(?:mutation|query)\s+(\w+)/)?.[1] || 'anonymous query';
    report.operations.push(operation);
  }
  if (/paypal|braintree/.test(url.hostname)) {
    report.providerRequests.push({
      host: url.hostname, path: url.pathname, method: request.method(),
    });
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) {
      report.blocked.push({ host: url.hostname, path: url.pathname, reason: 'provider write blocked' });
      await route.abort();
      return;
    }
  }
  await route.continue();
});

try {
  await page.goto(`${origin}/cart`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForFunction(
    () => document.querySelector('.commerce-cart')?.dataset.blockStatus === 'loaded',
    null,
    { timeout: 30000 },
  );
  report.seeded = await page.evaluate(async (sku) => {
    const cache = JSON.parse(sessionStorage.getItem('DROPIN__CART__CART__DATA') || 'null');
    if (cache?.totalQuantity) return false;
    const moduleURL = new URL('/scripts/__dropins__/storefront-cart/api.js', window.location.origin);
    const api = await import(moduleURL.href);
    const cart = await api.addProductsToCart([{ sku, quantity: 1 }]);
    if (cart?.totalQuantity !== 1) throw new Error('Guest cart setup did not produce one item');
    return true;
  }, fixture.products[0].sku);
  await page.goto(`${origin}/checkout`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('#customer-email', { timeout: 30000 });
  await page.locator('input[name="payment-method"][value="payment_services_paypal_hosted_fields"]')
    .locator('..').click({ timeout: 20000 });
  report.paymentMethodSet = await page.evaluate(async () => {
    const moduleURL = new URL('/scripts/__dropins__/storefront-checkout/api.js', window.location.origin);
    const api = await import(moduleURL.href);
    const cart = await api.setPaymentMethod({ code: 'payment_services_paypal_hosted_fields' });
    return cart?.selectedPaymentMethod?.code;
  });
  await page.waitForFunction(
    () => ['number', 'expirationDate', 'cvv']
      .every((id) => document.querySelector(`#CHECKOUT-card-container #${id} iframe`)),
  );
  await Promise.all(['number', 'expirationDate', 'cvv'].map((id) => page
    .frameLocator(`#CHECKOUT-card-container #${id} iframe`)
    .locator('input:not([type="hidden"])').first().waitFor({ state: 'visible', timeout: 20000 })));
  report.invalidSubmission = await page.evaluate(async () => {
    const moduleURL = new URL(
      '/scripts/__dropins__/storefront-payment-services/api.js',
      window.location.origin,
    );
    const api = await import(moduleURL.href);
    try {
      await api.submitCreditCard();
      return { rejected: false };
    } catch (error) {
      return { rejected: true, code: error.code };
    }
  });
  assert.equal(report.invalidSubmission.code, 'payment-services/credit-card-form-invalid');
  report.checkout = await page.evaluate(() => {
    const provider = window[btoa('paypalCreditCardCheckout')];
    const button = [...document.querySelectorAll('button')]
      .find((element) => /place order/i.test(element.textContent));
    return {
      path: window.location.pathname,
      sdkLoaded: typeof window.PaymentServicesSDK === 'function',
      hostedFieldsAvailable: Boolean(provider?.HostedFields),
      providerVersion: provider?.version || null,
      providerExports: Object.keys(provider || {}).filter((key) => /env|version/i.test(key)),
      selectedPaymentMethod: document.querySelector('input[name="payment-method"]:checked')?.value,
      hostedFieldContainers: ['number', 'expirationDate', 'cvv']
        .filter((id) => document.querySelector(`#CHECKOUT-card-container #${id}`)),
      placeOrder: button ? {
        disabled: button.disabled, visible: Boolean(button.getClientRects().length),
      } : null,
    };
  });
  report.frames = page.frames().filter((frame) => /^https?:/.test(frame.url())).map((frame) => {
    const url = new URL(frame.url());
    return { host: url.hostname, path: url.pathname, name: frame.name() };
  });
  assert.equal(report.checkout.hostedFieldContainers.length, 3);
  assert.ok(report.frames.filter((frame) => /hosted-field-(number|expirationDate|cvv)/.test(frame.name))
    .length === 3);
  assert.equal(
    report.blocked.some((entry) => entry.reason === 'payment/order write'),
    false,
    'Empty-field validation must stop before any financial operation is attempted',
  );
  await page.screenshot({ path: new URL('checkout.png', directory).pathname, fullPage: true });
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
} finally {
  try {
    if (page.url().startsWith(origin)) {
      const storage = await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage)));
      await writeFile(new URL('session.json', directory), JSON.stringify({
        origin,
        storage,
      }));
      await context.storageState({ path: new URL('storage.json', directory).pathname });
    }
    await writeFile(new URL('report.json', directory), `${JSON.stringify(report, null, 2)}\n`);
    console.info(JSON.stringify(report, null, 2));
  } finally {
    await context.close().finally(() => browser.close());
  }
}
