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

// Serves a page that issues one GraphQL mutation after the probe is installed. The backend
// rejects it; the page logs the drop-in style console error and optionally renders a hint.
async function checkBackendFeedback(context, { showHint, staleHint }) {
  const parent = new URL('.bombadil/', root);
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(`${fileURLToPath(parent)}backend-feedback-`);
  context.after(() => rm(directory, { recursive: true, force: true }));
  const spec = `${directory}/specification.mjs`;
  const trace = `${directory}/trace.bin`;
  const hint = '<div class="dropin-field__hint dropin-field__hint--error">Invalid phone</div>';
  const server = createServer((request, response) => {
    if (request.url === '/graphql') {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ data: null, errors: [{ message: phoneRejection }] }));
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(`<html><body><div class="dropin-field" id="field">
      <input id="shipping_telephone" value="abc">${staleHint ? hint : ''}
    </div><script>
      setTimeout(async () => {
        const response = await fetch('/graphql', {
          method: 'POST',
          body: 'mutation setShippingAddressOnCart { x }',
        });
        const body = await response.json();
        console.error('FetchError: ' + body.errors[0].message);
        ${showHint ? `document.getElementById('field').insertAdjacentHTML('beforeend', ${JSON.stringify(hint)});` : ''}
      }, 1500);
    </script></body></html>`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  context.after(() => new Promise((resolve) => { server.close(resolve); }));
  await writeFile(spec, `
    export { noConsoleErrors, backendErrorsAreShown } from ${JSON.stringify(specification)};
    import { actions, registerCustomAction } from '@antithesishq/bombadil/browser';
    const pause = registerCustomAction('testPause', async (_document, window) => {
      await new Promise(resolve => window.setTimeout(resolve, 100));
    });
    export const tick = actions(() => [pause()]);
  `);
  const result = await new Promise((resolve) => {
    const child = spawn(binary, [
      'browser', 'test', '--headless', '--time-limit', '8s', '--output-path', trace,
      `http://127.0.0.1:${server.address().port}/`, spec,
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
  const observed = rows.some((row) => row.metadata.snapshots.some((snapshot) => (
    snapshot.name === 'backend' && snapshot.value.errors.some((error) => (
      error.operation === 'setShippingAddressOnCart' && error.messages[0] === phoneRejection))
  )));
  assert.ok(observed, 'The fixture must observe the backend error.');
  return {
    ...result,
    violations: [...new Set(rows.flatMap((row) => row.metadata.violations.map((v) => v.name)))],
  };
}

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
