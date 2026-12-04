import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdir, mkdtemp, readFile, rm, writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import {
  combineRunReports, createRunReport, recordTraceState, summarizeCampaign,
} from './campaign-report.mjs';
import { checkoutFieldIds, serverAddressBook } from './checkout-fuzz-policy.mjs';
import { swarmProfiles } from './swarm-policy.mjs';

const root = new URL('../../', import.meta.url);
const binary = fileURLToPath(new URL('node_modules/.bin/bombadil', root));
const specification = fileURLToPath(new URL('checkout-fuzz-specification.mjs', import.meta.url));
const phoneRejection = 'The shipping address contains invalid data: Invalid Phone Number.';

test('swarm generators keep each chosen profile across navigation and exclude unrelated actions', {
  timeout: 90000,
}, async (context) => {
  const allowed = {
    fields: ['fuzzCheckoutField', 'fuzzCheckoutFieldAndHold', 'fuzzCheckoutRegion', 'restoreCheckoutFields'],
    'country-methods': ['fuzzCheckoutCountry', 'fuzzCheckoutMethod', 'fuzzAddressThenShippingMethod',
      'fuzzCheckoutRegion', 'restoreCheckoutFields', 'readCheckoutCountryRules'],
    navigation: ['fuzzCheckoutToggle', 'fuzzCheckoutNavigate', 'restoreCheckoutFields'],
  };
  const profiles = Object.keys(allowed);
  for (let index = 0; index < profiles.length; index += 1) {
    const profile = profiles[index];
    // eslint-disable-next-line no-await-in-loop
    const result = await runProbeFixture(context, {
      path: `/checkout?bombadil-swarm=${profile}`,
      timeLimit: '8s',
      graphql: { data: {} },
      properties: ['campaignNeverPlacesOrders', 'swarmProfileStaysFixed'],
      markup: `<input id="customer-email" value="test@example.invalid">
        <input id="shipping_city" value="Austin">
        <label><input type="checkbox" class="checkout-bill-to-shipping-address__checkbox"
          name="checkout-bill-to-shipping-address__checkbox" checked>Same billing</label>
        <select id="shipping_region"><option value="TX,57">Texas</option>
          <option value="CA,12">California</option></select>
        <label><input type="radio" name="payment-method" value="checkmo" checked>Check</label>
        <label><input type="radio" name="payment-method" value="banktransfer">Bank</label>
        <label><input type="radio" name="shipping-method" value="free" checked>Free</label>
        <label><input type="radio" name="shipping-method" value="flat">Flat</label>`,
      pageScript: 'sessionStorage.setItem(\'bombadil-checkout-prepared\', Date.now());',
      actionSource: `export { chooseSwarm, checkoutMutations } from ${JSON.stringify(specification)};`,
    });
    const generated = result.actionNames.filter((name) => name !== 'chooseCheckoutSwarm'
      && name !== 'waitForCheckoutFuzz');
    assert.ok(generated.length > 0, `${profile}: ${result.output}`);
    assert.ok(generated.every((name) => allowed[profile].includes(name)), generated.join(', '));
    assert.equal(result.report.perRun[0].profile, profile);
    assert.deepEqual(result.violations, [], result.output);
    assert.ok(result.received.every((body) => !/placeOrder/i.test(body)));
  }
});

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
  specificationPath = specification, actionSource = '', pageScript = '',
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
    const module = request.url.match(/^\/scripts\/__dropins__\/(storefront-account|storefront-auth|storefront-checkout|tools)\/([\w/.-]+)$/);
    if (module && !module[2].split('/').includes('..')) {
      const file = new URL(`node_modules/@dropins/${module[1]}/${module[2]}`, root);
      readFile(file).then((content) => {
        response.setHeader('Content-Type', module[2].endsWith('.css') ? 'text/css' : 'text/javascript');
        response.end(content);
      }, () => { response.writeHead(404).end(); });
      return;
    }
    if (new URL(request.url, 'http://localhost').pathname === '/graphql') {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        const source = body || decodeURIComponent(request.url);
        received.push(source);
        response.setHeader('Content-Type', 'application/json');
        const payload = typeof graphql === 'function'
          ? graphql(source) : responses[Math.min(served, responses.length - 1)];
        Promise.resolve(payload).then((value) => { response.end(JSON.stringify(value)); });
        served += 1;
      });
      return;
    }
    response.setHeader('Content-Type', 'text/html');
    response.end(`<html><head><script type="importmap">
      {"imports":{"@dropins/tools/":"/scripts/__dropins__/tools/"}}
      </script></head><body>${markup}<script>
      window.fixtureErrors = [];
      window.addEventListener('error', event => window.fixtureErrors.push(event.message));
      window.addEventListener('unhandledrejection', event =>
        window.fixtureErrors.push(String(event.reason)));
      </script><script type="module">${pageScript}</script><script>
      const fixtureRequest = setInterval(async () => {
        if (!window.bombadilFetchProbe
          || window.fetch !== window.bombadilFetchProbe.fetch) return;
        clearInterval(fixtureRequest);
        await new Promise(resolve => setTimeout(resolve, 1500));
        const response = await fetch('/graphql', {
          method: 'POST',
          body: ${JSON.stringify(requestBody)},
        });
        const body = await response.json();
        ${afterResponse}
      }, 20);
    </script></body></html>`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  context.after(() => new Promise((resolve) => { server.close(resolve); }));
  await writeFile(spec, `
    export { ${properties.join(', ')} } from ${JSON.stringify(specificationPath)};
    import { always } from '@antithesishq/bombadil';
    import { actions, extract as fixtureExtract, registerCustomAction }
      from '@antithesishq/bombadil/browser';
    import { backendProbe as installFixtureProbe }
      from ${JSON.stringify(fileURLToPath(new URL('checkout-state.mjs', import.meta.url)))};
    const fixtureProbe = fixtureExtract(({window}) => ({
      installed: installFixtureProbe(window).fetch === window.fetch,
    }));
    export const fixtureProbeIsInstalled = always(() => fixtureProbe.current.installed);
    const pause = registerCustomAction('testPause', async (_document, window) => {
      await new Promise(resolve => window.setTimeout(resolve, 100));
    });
    ${actionSource || 'export const tick = actions(() => [pause()]);'}
  `);
  const result = await new Promise((resolve) => {
    const child = spawn(binary, [
      'browser', 'test', '--headless', '--time-limit', timeLimit, '--output-path', trace,
      `http://127.0.0.1:${server.address().port}${path}`, spec,
    ], { detached: process.platform !== 'win32' });
    const stop = () => {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      try {
        if (process.platform === 'win32') child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    };
    const timer = setTimeout(stop, 35000);
    context.after(stop);
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => { output += error.message; });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
  const inspection = spawnSync(binary, ['trace', trace, '--json'], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(inspection.status, 0, inspection.error?.message || inspection.stderr);
  const rows = inspection.stdout.trim().split('\n').map(JSON.parse);
  const report = createRunReport(trace);
  rows.forEach((row) => recordTraceState(report, row));
  return {
    ...result,
    report: combineRunReports([report]),
    received,
    backend: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'backend')?.value),
    actionNames: rows.map((row) => row.metadata.action?.Custom?.name).filter(Boolean),
    states: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'campaignState')?.value),
    progress: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'progress')?.value),
    methodChecks: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'rejectedMethodChecks')?.value),
    signOutReports: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'signOutReport')?.value),
    signInReports: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'signInReport')?.value),
    paymentReports: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'paymentReport')?.value),
    couponReports: rows.map((row) => row.metadata.snapshots.find((s) => s.name === 'couponReport')?.value),
    violations: [...new Set(rows.flatMap((row) => row.metadata.violations.map((v) => v.name)))],
  };
}

const savedAddressResponse = {
  data: {
    customer: {
      addresses: [{
        id: 1,
        firstname: 'Saved',
        lastname: 'Austin',
        street: ['1 Saved Street'],
        city: 'Austin',
        postcode: '78758',
        country_code: 'US',
        telephone: '2025550100',
        region: { region_code: 'TX' },
      }],
    },
  },
};

test('customer setup keeps saved-street privacy values separate from the normalized book', async (context) => {
  const actionModule = fileURLToPath(new URL('checkout-actions.mjs', import.meta.url));
  const result = await runProbeFixture(context, {
    path: '/cart',
    timeLimit: '7s',
    properties: ['campaignNeverPlacesOrders'],
    graphql: savedAddressResponse,
    pageScript: `
      import { setEndpoint } from '/scripts/__dropins__/storefront-auth/api.js';
      setEndpoint(location.origin + '/graphql');
      document.cookie = 'auth_dropin_user_token=fixture-token; path=/';
    `,
    actionSource: `
      import { seedCustomer } from ${JSON.stringify(actionModule)};
      const progress = fixtureExtract(({window}) => ({
        ready: !!window.sessionStorage.getItem('bombadil-customer-ready'),
        book: JSON.parse(window.sessionStorage.getItem('bombadil-address-book') || 'null'),
        streets: JSON.parse(window.sessionStorage.getItem('bombadil-saved-address-streets') || 'null'),
      }));
      export const tick = actions(() => progress.current.ready ? [pause()] : [seedCustomer(1)]);
    `,
  });
  const prepared = result.progress.find((value) => value?.ready);
  assert.ok(prepared, result.output);
  assert.deepEqual(prepared.book, serverAddressBook(savedAddressResponse));
  assert.deepEqual(prepared.streets, ['1 Saved Street']);
});

async function checkSignOut(context, { leak = false, stuck = false } = {}) {
  const specificationPath = fileURLToPath(new URL('checkout-signout-specification.mjs', import.meta.url));
  return runProbeFixture(context, {
    specificationPath,
    path: '/checkout',
    timeLimit: stuck ? '13s' : '7s',
    properties: ['signOutLeavesNoCustomerData', 'signOutEndsSession', 'signedOutCheckoutIsGuest'],
    graphql: async (source) => {
      if (source.includes('RevokeFixtureToken')) {
        await new Promise((resolve) => { setTimeout(resolve, 750); });
      }
      return { data: {} };
    },
    markup: `<div class="checkout__shipping-form"><input id="shipping_firstname" value="Saved"></div>
      <button class="checkout-login-form__link" id="fixture-signout">Sign Out</button>
      <p>customer@example.invalid</p>`,
    pageScript: `
      document.cookie = 'auth_dropin_user_token=fixture-token; path=/';
      document.cookie = 'DROPIN__CART__CART-ID=fixture-cart; path=/';
      sessionStorage.setItem('bombadil-customer-ready', '1');
      sessionStorage.setItem('bombadil-private-typed', String(Date.now()));
      sessionStorage.setItem('bombadil-customer-email', 'customer@example.invalid');
      sessionStorage.setItem('bombadil-signout-cart', '{"customer":{"fixture":1}}');
      sessionStorage.setItem('bombadil-address-book',
        ${JSON.stringify(JSON.stringify(serverAddressBook(savedAddressResponse)))});
      sessionStorage.setItem('bombadil-saved-address-streets', '["1 Saved Street"]');
      document.getElementById('fixture-signout').onclick = async () => {
        const response = await fetch('/graphql', {
          method: 'POST', body: 'mutation RevokeFixtureToken { x }',
        });
        await response.json();
        ${stuck ? '' : `
          document.cookie = 'auth_dropin_user_token=; Max-Age=0; path=/';
          window.fixtureRevoked = true;
          await new Promise(resolve => setTimeout(resolve, 500));
          document.body.innerHTML = '<input id="customer-email">';
          ${leak ? 'sessionStorage.setItem(\'leftover-address\', \'{"street":["1 Saved Street"]}\');' : ''}
        `}
      };
    `,
    actionSource: `
      export { signOutExploration } from ${JSON.stringify(specificationPath)};
      const progress = fixtureExtract(({window}) => ({ revoked: !!window.fixtureRevoked }));
      export const tick = actions(() => [pause()]);
    `,
  });
}

test('sign-out privacy waits for revocation and the guest UI before checking customer data', async (context) => {
  const result = await checkSignOut(context);
  assert.deepEqual(result.violations, [], result.output);
  assert.ok(result.signOutReports.some((value) => value?.requested && !value.signedOut));
  assert.ok(result.signOutReports.some((value) => value?.signedOut));
  assert.ok(result.progress.some((value, index) => (
    value?.revoked && !result.signOutReports[index]?.signedOut
  )), 'Revocation alone must not trigger the privacy check on the old customer UI.');
  assert.ok(result.signOutReports.filter((value) => value?.requested && !value.signedOut)
    .every((value) => value.leaks.length === 0));
});

test('sign-out privacy catches a saved street left after email and typed values are cleared', async (context) => {
  const result = await checkSignOut(context, { leak: true });
  assert.deepEqual(result.violations, ['signOutLeavesNoCustomerData'], result.output);
  assert.ok(result.signOutReports.some((value) => value?.leaks.some((entry) => (
    entry.where === 'sessionStorage:leftover-address' && entry.value === '1 Saved Street'
  ))));
});

test('a sign-out request that never ends the authenticated session still fails', async (context) => {
  const result = await checkSignOut(context, { stuck: true });
  assert.deepEqual(result.violations, ['signOutEndsSession'], result.output);
  assert.ok(result.signOutReports.some((value) => value?.requested));
  assert.ok(result.signOutReports.every((value) => !value?.signedOut));
});

async function checkSignIn(context, fault = '') {
  const specificationPath = fileURLToPath(new URL('checkout-signin-specification.mjs', import.meta.url));
  const actionModule = fileURLToPath(new URL('checkout-signin-actions.mjs', import.meta.url));
  const cart = (quantity) => ({
    total_quantity: quantity,
    itemsV2: { total_count: 1, items: [{ product: { sku: 'ADB150' }, quantity }] },
    is_virtual: false,
    prices: { grand_total: { value: quantity * 15 } },
    selected_payment_method: { code: 'checkmo' },
    shipping_addresses: [{
      selected_shipping_method: { carrier_code: 'flatrate', method_code: 'flatrate', amount: { value: quantity * 5 } },
      available_shipping_methods: [{ available: true, carrier_code: 'flatrate', method_code: 'flatrate' }],
    }],
  });
  return runProbeFixture(context, {
    specificationPath,
    path: '/checkout',
    timeLimit: fault === 'lost-cart' ? '28s' : '23s',
    requestBody: 'query FixtureReady { x }',
    properties: [
      'cancelledSignInPreservesCheckout', 'rejectedSignInPreservesCheckout',
      'signedInCheckoutMatchesCustomerCart', 'campaignNeverPlacesOrders',
    ],
    graphql: (source) => {
      if (/generateCustomerToken/.test(source)) {
        return source.includes('incorrect')
          ? { errors: [{ message: 'The account sign-in was incorrect.' }] }
          : { data: { generateCustomerToken: { token: 'fixture-customer-token' } } };
      }
      if (source.includes('BombadilSignInCart')) {
        return source.includes('customerCart')
          ? {
            data: {
              customerCart: cart(fault === 'lost-cart' ? 1 : 2),
              customer: { email: 'customer@example.invalid', addresses: [{ id: 1 }] },
            },
          }
          : { data: { cart: cart(1) } };
      }
      return {
        data: {
          customer: { firstname: 'Fixture', lastname: 'Customer', email: 'customer@example.invalid' },
          storeConfig: { customer_token_lifetime: 1, website_code: 'base' },
        },
      };
    },
    markup: `<button class="checkout-login-form__link" id="open-signin">Sign In</button>
      <input id="customer-email" value="guest@example.invalid">
      <div class="checkout__shipping-form"><input id="shipping_street" value="100 Guest Street"></div>
      <label><input type="radio" name="shipping-method" value="flatrate - flatrate" checked>Flat rate</label>
      <label><input type="radio" name="payment-method" value="checkmo" checked>Check</label>
      <div class="cart-order-summary__total">$15.00</div>
      <div class="checkout-estimate-shipping__price">$5.00</div>
      ${fault === 'hidden-error' ? `<style>
        dialog [role="alert"], dialog .dropin-in-line-alert, dialog .dropin-alert-banner,
        dialog .dropin-field__hint--error {display:none!important}
      </style>` : ''}`,
    pageScript: `
      import { initialize, setEndpoint } from '/scripts/__dropins__/storefront-auth/api.js';
      import { initializers } from '@dropins/tools/initializer.js';
      import { render } from '/scripts/__dropins__/storefront-auth/render.js';
      import AuthCombine from '/scripts/__dropins__/storefront-auth/containers/AuthCombine.js';
      setEndpoint(location.origin + '/graphql');
      await initializers.mountImmediately(initialize, { langDefinitions: { default: {} } });
      document.cookie = 'DROPIN__CART__CART-ID=guest-cart; path=/';
      sessionStorage.setItem('bombadil-customer-email', 'customer@example.invalid');
      sessionStorage.setItem('bombadil-customer-password', 'Bmb-fixture-Password-1a');
      sessionStorage.setItem('bombadil-signout-cart', JSON.stringify({
        customer: { [JSON.stringify(['ADB150', null, []])]: 1 },
      }));
      const renderCustomer = () => {
        document.cookie = 'auth_dropin_user_token=fixture-customer-token; path=/';
        document.cookie = 'DROPIN__CART__CART-ID=customer-cart; path=/';
        document.getElementById('customer-email').remove();
        document.getElementById('open-signin').textContent = 'Sign Out';
        document.querySelector('.checkout__shipping-form').innerHTML =
          '<label><input type="radio" name="selectedShippingAddress" value="1" checked>Saved address</label>';
        document.querySelector('.cart-order-summary__total').textContent = '$30.00';
        document.querySelector('.checkout-estimate-shipping__price').textContent = '$10.00';
        const same = document.createElement('input');
        same.type = 'checkbox'; same.checked = true;
        same.className = 'checkout-bill-to-shipping-address__checkbox';
        document.body.append(same);
      };
      if (sessionStorage.getItem('fixture-signed-in')) renderCustomer();
      document.getElementById('open-signin').onclick = async () => {
        const modal = document.createElement('dialog');
        const content = document.createElement('div');
        const close = document.createElement('button');
        close.type = 'button';
        close.setAttribute('aria-label', 'Close');
        close.textContent = 'Close';
        close.onclick = () => {
          ${fault === 'cancel-input-loss' ? "document.getElementById('shipping_street').value = '';" : ''}
          modal.close(); modal.remove();
        };
        modal.append(content, close);
        document.body.append(modal);
        modal.showModal();
        await render.render(AuthCombine, { signInFormConfig: {
          onSuccessCallback: () => {
            sessionStorage.setItem('fixture-signed-in', 'true');
            location.reload();
          },
        } })(content);
      };
    `,
    actionSource: `
      import { advanceSignIn, signInReport }
        from ${JSON.stringify(actionModule)};
      const progress = fixtureExtract(({document, window}) => ({
        errors: window.fixtureErrors,
        dialog: document.querySelector('dialog[open]')?.innerText,
      }));
      export const tick = actions(() => signInReport.current.pending
        || signInReport.current.error || signInReport.current.stage === 'complete'
        ? [pause()] : [advanceSignIn()]);
    `,
  });
}

test('checkout sign-in uses the real form for cancellation, rejection and a successful cart merge', async (context) => {
  const result = await checkSignIn(context);
  const queries = result.received.map((body) => {
    try { return JSON.parse(body).query; } catch { return body; }
  });
  assert.deepEqual(result.violations, [], `${result.output}
    ${JSON.stringify({
    queries,
    progress: result.progress.at(-1),
    report: result.signInReports.at(-1),
  })}`);
  const report = result.signInReports.find((value) => value?.stage === 'complete');
  assert.ok(report, `${result.output}\n${JSON.stringify(result.signInReports.at(-1))}`);
  assert.equal(report.checks.rejected.rejectionObserved, true);
  assert.ok(report.checks.rejected.feedback);
  assert.equal(result.received.filter((body) => /generateCustomerToken/.test(body)).length, 2);
  assert.ok(result.signInReports.some((value) => value?.checks.cancel));
  assert.ok(
    new Set(result.signInReports.map((value) => value?.page)).size >= 2,
    'Successful UI sign-in must be verified even when checkout reloads.',
  );
  assert.ok(
    result.signInReports.every((value) => !Object.keys(value?.observedCart || {}).length),
    'Independent reads must not replace the page-observed cart.',
  );
});

test('checkout sign-in cancellation detects guest input loss', async (context) => {
  const result = await checkSignIn(context, 'cancel-input-loss');
  assert.ok(result.violations.includes('cancelledSignInPreservesCheckout'), result.output);
});

test('checkout sign-in rejects a silent authentication failure', async (context) => {
  const result = await checkSignIn(context, 'hidden-error');
  assert.ok(result.violations.includes('rejectedSignInPreservesCheckout'), result.output);
  assert.ok(result.signInReports.some((value) => value?.error?.includes('visible feedback')));
});

test('checkout sign-in detects a customer cart that lost the guest quantity', async (context) => {
  const result = await checkSignIn(context, 'lost-cart');
  assert.ok(result.violations.includes('signedInCheckoutMatchesCustomerCart'), result.output);
});

test('checkout sign-in specification loads as a complete Bombadil entry point', async (context) => {
  const specificationPath = fileURLToPath(new URL('checkout-signin-specification.mjs', import.meta.url));
  const result = await runProbeFixture(context, {
    specificationPath,
    properties: [],
    path: '/checkout',
    timeLimit: '5s',
    graphql: { data: {} },
    actionSource: `export * from ${JSON.stringify(specificationPath)};`,
  });
  assert.equal(result.code, 0, result.output);
  assert.ok(result.signInReports.length > 0);
});

async function checkPaymentTransitions(context, fault = '') {
  let payment = 'checkmo';
  let shipping = 'flatrate';
  let country = 'US';
  const specificationPath = fileURLToPath(new URL('checkout-payment-specification.mjs', import.meta.url));
  const actionModule = fileURLToPath(new URL('checkout-payment-actions.mjs', import.meta.url));
  return runProbeFixture(context, {
    specificationPath,
    properties: ['paymentSelectionSurvivesUpdates', 'paymentScenarioCompletes'],
    path: '/checkout',
    timeLimit: fault === 'stale-payment' ? '26s' : '12s',
    graphql: (source) => {
      if (source.includes('BombadilPaymentCart')) {
        if (fault === 'read-failed') return { errors: [{ message: 'Independent read unavailable.' }] };
        const unavailable = country === 'MG'
          && ['clear-unavailable', 'stale-payment'].includes(fault);
        return {
          data: {
            cart: {
              is_virtual: false,
              selected_payment_method: unavailable ? null : { code: payment },
              available_payment_methods: (unavailable ? ['checkmo'] : ['checkmo', 'purchaseorder', 'banktransfer'])
                .map((code) => ({ code })),
              shipping_addresses: [{
                country: { code: country },
                selected_shipping_method: { carrier_code: shipping, method_code: shipping },
                available_shipping_methods: ['flatrate', 'freeshipping'].map((code) => ({
                  carrier_code: code, method_code: code, available: true,
                })),
              }],
            },
          },
        };
      }
      if (source.startsWith('{')) {
        const { variables } = JSON.parse(source);
        if (variables?.payment) payment = variables.payment;
        if (variables?.shipping) shipping = variables.shipping;
        if (variables?.country) country = variables.country;
      }
      return { data: {} };
    },
    markup: `
      <label><input name="payment-method" type="radio" value="checkmo" checked>Check</label>
      <label><input name="payment-method" type="radio" value="purchaseorder">Purchase order</label>
      <label><input name="payment-method" type="radio" value="banktransfer">Bank transfer</label>
      <label><input name="shipping-method" type="radio" value="flatrate - flatrate" checked>Flat</label>
      <label><input name="shipping-method" type="radio" value="freeshipping - freeshipping">Free</label>
      <select id="shipping_country_code"><option value="US">US</option>
        <option value="MG">Madagascar</option></select>
      <button class="checkout-place-order__button">Place order</button>
    `,
    pageScript: `
      import { setEndpoint } from '/scripts/__dropins__/storefront-checkout/api.js';
      setEndpoint(location.origin + '/graphql');
      document.cookie = 'DROPIN__CART__CART-ID=fixture-cart; path=/';
      document.addEventListener('change', async event => {
        const input = event.target;
        let variables;
        if (input.name === 'payment-method') variables = { payment: input.value };
        if (input.name === 'shipping-method') variables = { shipping: input.value.split(' - ')[0] };
        if (input.id === 'shipping_country_code') variables = { country: input.value };
        if (!variables) return;
        await fetch('/graphql', {
          method: 'POST',
          body: JSON.stringify({ query: 'mutation FixtureCheckoutSave { x }', variables }),
        });
        if (input.id === 'shipping_country_code' && ${JSON.stringify(fault)} === 'clear-unavailable') {
          document.querySelectorAll('input[name="payment-method"]').forEach(radio => {
            radio.checked = false;
          });
          document.querySelector('.checkout-place-order__button').disabled = true;
        }
      });
    `,
    actionSource: `
      import { advancePayment, paymentReport } from ${JSON.stringify(actionModule)};
      export const tick = actions(() => paymentReport.current.pending || paymentReport.current.error
        || paymentReport.current.stage === 'complete' ? [pause()] : [advancePayment()]);
    `,
  });
}

test('payment transitions preserve eligible selection across confirmed shipping and country saves', async (context) => {
  const result = await checkPaymentTransitions(context);
  assert.deepEqual(result.violations, [], `${result.output}\n${JSON.stringify(result.paymentReports.at(-1))}`);
  const report = result.paymentReports.find((value) => value?.stage === 'complete');
  assert.ok(report, JSON.stringify(result.paymentReports.at(-1)));
  assert.equal(report.chosen, 'banktransfer');
  assert.equal(report.checks.shipping.cart.shipping_addresses[0].selected_shipping_method.method_code, 'freeshipping');
  assert.equal(report.checks.country.cart.shipping_addresses[0].country.code, 'MG');
  assert.ok(result.paymentReports.every((value) => !Object.keys(value?.observedCart || {}).length));
});

test('payment transitions accept clearing an unavailable choice and blocking order', async (context) => {
  const result = await checkPaymentTransitions(context, 'clear-unavailable');
  assert.deepEqual(result.violations, [], result.output);
  assert.ok(result.paymentReports.some((value) => value?.stage === 'complete'));
});

test('payment transitions detect stale UI after fresh Commerce removes the chosen payment', async (context) => {
  const result = await checkPaymentTransitions(context, 'stale-payment');
  assert.ok(result.violations.includes('paymentSelectionSurvivesUpdates'), result.output);
  const report = result.paymentReports.find((value) => value?.checks.country);
  assert.ok(report, JSON.stringify(result.paymentReports.at(-1)));
  assert.ok(report.checks.country.differences.includes('selected payment is unavailable'));
  assert.ok(result.paymentReports.every((value) => !Object.keys(value?.observedCart || {}).length));
});

test('payment transitions fail rather than claim coverage without an independent cart read', async (context) => {
  const result = await checkPaymentTransitions(context, 'read-failed');
  assert.ok(result.violations.includes('paymentSelectionSurvivesUpdates'), result.output);
  const report = result.paymentReports.find((value) => value?.error);
  assert.match(report?.error || '', /Independent payment cart read failed/);
  assert.notEqual(result.paymentReports.at(-1)?.stage, 'complete');
});

test('payment specification loads as a complete Bombadil entry point', async (context) => {
  const specificationPath = fileURLToPath(new URL('checkout-payment-specification.mjs', import.meta.url));
  const result = await runProbeFixture(context, {
    specificationPath,
    properties: [],
    path: '/checkout',
    timeLimit: '3s',
    graphql: { data: {} },
    actionSource: `export * from ${JSON.stringify(specificationPath)};`,
  });
  assert.equal(result.code, 0, result.output);
  assert.ok(result.paymentReports.length > 0);
});

async function checkCoupons(context, fault = '') {
  let applied = false;
  const specificationPath = fileURLToPath(new URL('checkout-coupon-specification.mjs', import.meta.url));
  const actionModule = fileURLToPath(new URL('checkout-coupon-actions.mjs', import.meta.url));
  return runProbeFixture(context, {
    specificationPath,
    properties: ['couponCheckoutMatchesCommerce', 'couponScenarioCompletes'],
    path: '/checkout',
    timeLimit: fault === 'phantom-discount' ? '27s' : '15s',
    requestBody: 'query FixtureReady { x }',
    graphql: (source) => {
      if (source.includes('BombadilCouponCart')) {
        return {
          data: {
            cart: {
              is_virtual: false,
              applied_coupons: applied ? [{ code: '10-OFF' }] : null,
              prices: {
                grand_total: { value: applied ? 25 : 35 },
                discounts: applied ? [{ amount: { value: 10 } }] : null,
              },
              selected_payment_method: { code: 'checkmo' },
              available_payment_methods: [{ code: 'checkmo' }],
              shipping_addresses: [{
                selected_shipping_method: { carrier_code: 'flat', method_code: 'flat', amount: { value: 5 } },
                available_shipping_methods: [{ available: true, carrier_code: 'flat', method_code: 'flat' }],
              }],
            },
          },
        };
      }
      if (source.includes('applyCouponsToCart')) {
        const codes = JSON.parse(source).variables.couponCodes;
        if (codes.length && codes[0] !== '10-OFF') {
          return { errors: [{ message: 'Coupon does not exist.' }] };
        }
        applied = codes.length > 0;
      }
      return { data: {} };
    },
    markup: `
      <label><input name="payment-method" type="radio" value="checkmo" checked>Check</label>
      <label><input name="shipping-method" type="radio" value="flat - flat" checked>Flat</label>
      <div class="checkout-estimate-shipping__price">$5.00</div>
      <div class="cart-order-summary__total">$35.00</div>
      <div id="discounts"></div>
      <div class="cart-coupons"><form><input name="coupon"><button type="submit">Apply</button></form>
        <div id="applied"></div><div data-testid="coupon-code-error"></div></div>
    `,
    pageScript: `
      import { setEndpoint } from '/scripts/__dropins__/storefront-checkout/api.js';
      setEndpoint(location.origin + '/graphql');
      document.cookie = 'DROPIN__CART__CART-ID=fixture-cart; path=/';
      sessionStorage.setItem('bombadil-mode', JSON.stringify({couponCode:'10-OFF'}));
      const request = async codes => {
        const response = await fetch('/graphql', {
          method:'POST',
          body:JSON.stringify({
            query:'mutation ($sort: Sort = {field: CREATED_AT}) { applyCouponsToCart(input: {}) { x } }',
            variables:{couponCodes:codes},
          }),
        });
        const body = await response.json();
        const invalid = !!body.errors;
        const discount = !invalid && codes.length || invalid && ${JSON.stringify(fault)} === 'phantom-discount';
        document.querySelector('[data-testid="coupon-code-error"]').textContent =
          invalid ? 'Coupon does not exist.' : '';
        ${fault === 'hidden-error' ? "document.querySelector('[data-testid=\"coupon-code-error\"]').hidden = true;" : ''}
        document.getElementById('discounts').innerHTML = discount
          ? '<span data-testid="summary-discount-total">-$10.00</span>' : '';
        document.querySelector('.cart-order-summary__total').textContent = discount ? '$25.00' : '$35.00';
        document.getElementById('applied').innerHTML = !invalid && codes.length
          ? '<span class="coupon-code-form__applied-item">10-OFF<button type="button" data-testid="remove-coupon-1"></button></span>' : '';
      };
      document.querySelector('.cart-coupons form').onsubmit = event => {
        event.preventDefault(); request([document.querySelector('input[name="coupon"]').value]);
      };
      document.getElementById('applied').onclick = event => {
        if (event.target.closest('button')) request([]);
      };
    `,
    actionSource: `
      import { advanceCoupon, couponReport } from ${JSON.stringify(actionModule)};
      export const tick = actions(() => couponReport.current.pending || couponReport.current.error
        || couponReport.current.stage === 'complete' ? [pause()] : [advanceCoupon()]);
    `,
  });
}

test('checkout coupon actions apply, remove and visibly reject with independent Commerce comparisons', async (context) => {
  const result = await checkCoupons(context);
  assert.deepEqual(result.violations, [], `${result.output}\n${JSON.stringify(result.couponReports.at(-1))}`);
  const report = result.couponReports.find((value) => value?.stage === 'complete');
  assert.ok(report, JSON.stringify(result.couponReports.at(-1)));
  assert.equal(report.checks.apply.cart.prices.grand_total.value, 25);
  assert.equal(report.checks.remove.cart.prices.grand_total.value, 35);
  assert.equal(report.checks.reject.rejectionObserved, true);
  assert.ok(report.checks.reject.feedback);
  assert.ok(result.couponReports.every((value) => !value?.observedCart.grandTotal));
  assert.equal(result.received.filter((source) => source.includes('applyCouponsToCart')).length, 3);
});

test('checkout coupon actions detect a phantom discount after a rejected code', async (context) => {
  const result = await checkCoupons(context, 'phantom-discount');
  assert.ok(result.violations.includes('couponCheckoutMatchesCommerce'), result.output);
  const report = result.couponReports.find((value) => value?.error);
  assert.ok(report?.checks.reject.differences.includes('displayed discount'), JSON.stringify(report));
});

test('checkout coupon actions detect a rejected code without scoped visible feedback', async (context) => {
  const result = await checkCoupons(context, 'hidden-error');
  assert.ok(result.violations.includes('couponCheckoutMatchesCommerce'), result.output);
  assert.ok(result.couponReports.some((value) => value?.error?.includes('scoped feedback')));
});

test('checkout coupon specification loads as a complete Bombadil entry point', async (context) => {
  const specificationPath = fileURLToPath(new URL('checkout-coupon-specification.mjs', import.meta.url));
  const result = await runProbeFixture(context, {
    specificationPath,
    properties: [],
    path: '/checkout',
    timeLimit: '3s',
    graphql: { data: {} },
    actionSource: `export * from ${JSON.stringify(specificationPath)};`,
  });
  assert.equal(result.code, 0, result.output);
  assert.ok(result.couponReports.length > 0);
});

const countryResponse = {
  data: {
    countries: [
      {
        two_letter_abbreviation: 'US',
        full_name_locale: 'United States',
        available_regions: [
          { id: 57, code: 'TX', name: 'Texas' }, { id: 12, code: 'CA', name: 'California' },
        ],
      },
      {
        two_letter_abbreviation: 'CA',
        full_name_locale: 'Canada',
        available_regions: [
          { id: 74, code: 'ON', name: 'Ontario' },
        ],
      },
      { two_letter_abbreviation: 'HK', full_name_locale: 'Hong Kong', available_regions: null },
    ],
    storeConfig: { countries_with_required_region: 'US,CA', optional_zip_countries: 'HK' },
  },
};

test('upstream address setter reproduces silent server validation rejections', {
  timeout: 90000,
}, async (context) => {
  const messages = ['Region is required.', 'Invalid City.', '"lastname" is required. Enter and try again.'];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    // eslint-disable-next-line no-await-in-loop
    const result = await runProbeFixture(context, {
      path: '/checkout',
      timeLimit: '9s',
      properties: ['addressErrorsAreShown', 'backendErrorsAreShown'],
      requestBody: 'query FixtureReady { x }',
      graphql: (source) => {
        if (/mutation setShippingAddress/.test(source)) {
          return { errors: [{ message }] };
        }
        return {
          data: {
            storeConfig: {},
            cart: {
              id: 'fixture-cart',
              items: [],
              total_quantity: 0,
              billing_address: null,
              shipping_addresses: [],
              available_payment_methods: [],
              selected_payment_method: null,
              prices: { grand_total: { value: 0, currency: 'USD' } },
            },
          },
        };
      },
      markup: '<div class="checkout__shipping-form"></div><div class="checkout__server-error"></div>',
      pageScript: `
        import { initializeCheckout, setEndpoint }
          from '/scripts/__dropins__/storefront-checkout/api.js';
        import { setAddressOnCart }
          from '/scripts/__dropins__/storefront-checkout/lib/utils.js';
        import { render } from '/scripts/__dropins__/storefront-checkout/render.js';
        import ServerError from '/scripts/__dropins__/storefront-checkout/containers/ServerError.js';
        window.fixtureConsoleErrors = [];
        const logError = console.error;
        console.error = (...args) => {
          window.fixtureConsoleErrors.push(args.map(String).join(' '));
          logError(...args);
        };
        setEndpoint(location.origin + '/graphql');
        await render.render(ServerError, {})(document.querySelector('.checkout__server-error'));
        await initializeCheckout({ id: 'fixture-cart' });
        window.fixtureReady = true;
        const save = setAddressOnCart({ type: 'shipping', debounceMs: 50 });
        window.fixtureSave = () => {
          window.fixtureReturn = typeof save({
            isDataValid: true,
            data: {
              firstName: 'Bombadil', lastName: 'Test', street: ['100 Test Street'],
              city: 'Austin', postcode: '78758', telephone: '2025550100',
              countryCode: 'US', region: { regionCode: 'TX', regionId: 57, region: 'Texas' },
            },
          });
        };
      `,
      actionSource: `
        const progress = fixtureExtract(({ document, window }) => ({
          ready: window.fixtureReady,
          saved: window.fixtureSaved,
          returned: window.fixtureReturn,
          errors: window.fixtureErrors,
          consoleErrors: window.fixtureConsoleErrors,
          feedback: document.querySelector('.checkout__server-error')?.textContent,
        }));
        const save = registerCustomAction('reproduceAddressRejection', async (_document, window) => {
          window.fixtureSaved = true;
          window.fixtureSave();
        });
        export const tick = actions(() => progress.current.ready && !progress.current.saved
          ? [save()] : [pause()]);
      `,
    });
    const saves = result.received.filter((source) => /mutation setShippingAddress/.test(source));
    assert.equal(saves.length, 1, `${message}: ${result.output}\n${JSON.stringify(result.progress.at(-1))}`);
    assert.deepEqual([...result.violations].sort(), ['addressErrorsAreShown', 'backendErrorsAreShown']);
    const rejected = result.backend.at(-1).errors.find((error) => error.messages.includes(message));
    assert.ok(rejected, JSON.stringify(result.backend.at(-1)));
    assert.equal(rejected.shown, false);
    assert.equal(rejected.addressShown, false);
    assert.equal(result.progress.at(-1).returned, 'undefined');
    assert.equal(result.progress.at(-1).feedback, '');
    assert.deepEqual(result.progress.at(-1).errors, []);
    assert.equal(result.progress.at(-1).consoleErrors.length, 1);
    assert.ok(result.progress.at(-1).consoleErrors[0].includes(message));
    assert.ok(result.received.every((source) => !/placeOrder/i.test(source)));
  }
});

test('address country switches update the real shipping and billing form controls', async (context) => {
  const actionsModule = fileURLToPath(new URL('checkout-address-actions.mjs', import.meta.url));
  const result = await runProbeFixture(context, {
    path: '/checkout',
    timeLimit: '28s',
    properties: ['addressFieldsFollowCountry'],
    requestBody: 'query GET_COUNTRIES_QUERY { countries { two_letter_abbreviation } }',
    afterResponse: 'setTimeout(() => { window.bombadilFetchProbe.countryRules = null; }, 100);',
    graphql: (body) => {
      if (!body.includes('GET_ATTRIBUTES_FORM')) return countryResponse;
      const fields = ['firstname', 'lastname', 'street', 'city', 'country_code', 'region', 'postcode', 'telephone'];
      return {
        data: {
          attributesForm: {
            items: fields.map((code, index) => ({
              code,
              label: code,
              entity_type: 'CUSTOMER_ADDRESS',
              frontend_input: code === 'country_code' ? 'SELECT' : 'TEXT',
              frontend_class: '',
              is_required: true,
              is_unique: false,
              default_value: '',
              options: [],
              multiline_count: code === 'street' ? 2 : 0,
              sort_order: index,
              validate_rules: [],
            })),
            errors: [],
          },
        },
      };
    },
    markup: '<div class="checkout__shipping-form"></div><div class="checkout__billing-form"></div>',
    pageScript: `
      import { initialize, setEndpoint } from '/scripts/__dropins__/storefront-account/api.js';
      import { initializers } from '@dropins/tools/initializer.js';
      import { render } from '/scripts/__dropins__/storefront-account/render.js';
      import AddressForm from '/scripts/__dropins__/storefront-account/containers/AddressForm.js';
      setEndpoint(location.origin + '/graphql');
      await initializers.mountImmediately(initialize, { langDefinitions: { default: {} } });
      window.fixtureChanges = { shipping: [], billing: [] };
      for (const kind of ['shipping', 'billing']) {
        await render.render(AddressForm, {
          fieldIdPrefix: kind, formName: kind, isOpen: true,
          hideActionFormButtons: true, showShippingCheckBox: false, showBillingCheckBox: false,
          inputsDefaultValueSet: {
            firstName: 'Bombadil', lastName: 'Test', street: ['100 Test Street'], city: 'Austin',
            postcode: '78758', telephone: '2025550100', countryCode: 'US',
            region: { regionCode: 'TX', regionId: 57, region: 'Texas' },
          },
          onChange: values => window.fixtureChanges[kind].push(values),
        })(document.querySelector('.checkout__' + kind + '-form'));
      }
      window.fixtureStep = 0;
      document.addEventListener('change', event => {
        if (event.target.id.endsWith('_country_code')) window.fixtureStep += 1;
      });
    `,
    actionSource: `
      import { extract } from '@antithesishq/bombadil/browser';
      import { chooseCountry, readCountryRules } from ${JSON.stringify(actionsModule)};
      const progress = extract(({ document, window }) => ({
        ready: ['shipping', 'billing'].every(kind =>
          document.getElementById(kind + '_country_code')?.options.length === 3),
        step: window.fixtureStep ?? 0,
        errors: window.fixtureErrors,
        rulesKnown: Boolean(window.bombadilFetchProbe?.countryRules),
        focused: window.fixtureFocused,
        changes: window.fixtureChanges,
      }));
      const prepare = registerCustomAction('prepareCountrySwitch', async (document, window) => {
        for (const kind of ['shipping', 'billing']) {
          document.getElementById(kind + '_telephone').focus();
          document.getElementById(kind + '_telephone').blur();
          window.fixtureChanges[kind] = [];
        }
        window.fixtureFocused = true;
      });
      const steps = [
        ['shipping', 'HK'], ['billing', 'HK'], ['shipping', 'CA'],
        ['billing', 'CA'], ['shipping', 'US'], ['billing', 'US'],
      ];
      export const tick = actions(() => {
        if (!progress.current.ready) return [pause()];
        if (!progress.current.rulesKnown) return [readCountryRules()];
        if (!progress.current.focused) return [prepare()];
        return steps[progress.current.step]
          ? [chooseCountry(...steps[progress.current.step])] : [pause()];
      });
    `,
  });
  const expectedRegions = { HK: [], CA: ['ON,74'], US: ['TX,57', 'CA,12'] };
  ['shipping', 'billing'].forEach((kind) => {
    const controls = result.states.flatMap((state) => state?.addressControls || [])
      .filter((form) => form.kind === kind);
    ['US', 'CA', 'HK'].forEach((country) => {
      assert.ok(
        controls.some((form) => form.country === country
        && form.regionType === (country === 'HK' ? 'INPUT' : 'SELECT')
        && form.regionRequired === (country !== 'HK')
        && form.postcodeRequired === (country !== 'HK')
        && JSON.stringify(form.regions) === JSON.stringify(expectedRegions[country])),
        `${kind} must render ${country} rules: ${JSON.stringify({
          controls: [...new Set(controls.map(JSON.stringify))], progress: result.progress.at(-1),
        })}`,
      );
    });
    assert.deepEqual(result.violations, [], result.output);
    assert.deepEqual(result.progress.at(-1)?.errors, []);
    assert.equal(result.progress.at(-1)?.step, 6, 'Both forms must switch back to US.');
    assert.ok(result.progress.at(-1)?.changes[kind].some((change) => (
      change.data.countryCode === 'HK' && change.isDataValid
        && !change.data.region.regionCode
    )), `${kind} must emit a valid country-only change so checkout can save it.`);
  });
  assert.ok(result.actionNames.includes('fuzzCheckoutCountry'));
  assert.ok(result.actionNames.includes('readCheckoutCountryRules'));
  assert.ok(result.received.every((body) => !/mutation/i.test(body)));
});

test('address country property detects stale postcode and region controls after a switch', async (context) => {
  const result = await runProbeFixture(context, {
    path: '/checkout',
    timeLimit: '7s',
    properties: ['addressFieldsFollowCountry'],
    requestBody: 'query GET_COUNTRIES_QUERY { countries { two_letter_abbreviation } }',
    graphql: countryResponse,
    markup: `<div class="checkout__shipping-form">
      <input id="shipping_firstname" value="Bombadil">
      <select id="shipping_country_code"><option value="US">US</option><option value="HK">HK</option></select>
      <select id="shipping_region" aria-required="true"><option value="TX,57">Texas</option>
      <option value="CA,12">California</option></select>
      <input id="shipping_postcode" aria-required="true"></div>`,
    afterResponse: `document.getElementById('shipping_country_code').value = 'HK';
      document.getElementById('shipping_country_code').dispatchEvent(new Event('change', { bubbles: true }));`,
  });
  assert.deepEqual(result.violations, ['addressFieldsFollowCountry']);
});

test('rejected address requires new visible feedback for that form or the backend message', async (context) => {
  const cases = [
    { feedback: '<div class="checkout__shipping-form"><span role="alert">Invalid address</span></div>', fails: false },
    { feedback: `<div class="checkout__server-error">${phoneRejection}</div>`, fails: false },
    { feedback: '<div class="checkout__billing-form"><span role="alert">Unrelated billing error</span></div>', fails: true },
    { feedback: '<div hidden class="checkout__shipping-form"><span role="alert">Invalid address</span></div>', fails: true },
    { feedback: '', fails: true },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const { feedback, fails } = cases[index];
    // eslint-disable-next-line no-await-in-loop
    const result = await runProbeFixture(context, {
      path: '/checkout',
      timeLimit: '7s',
      properties: ['addressErrorsAreShown'],
      graphql: { errors: [{ message: phoneRejection }] },
      markup: `<div class="checkout__shipping-form"><span role="alert">Old error</span></div>
        <div class="checkout__billing-form"><span role="alert">Invalid address</span></div>`,
      afterResponse: `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(feedback)});`,
    });
    assert.equal(result.violations.includes('addressErrorsAreShown'), fails, feedback);
  }
});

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

test('overlapping email rejections share only new feedback for the same email edit', async (context) => {
  const email = `${'a'.repeat(65)}@example.invalid`;
  const peerUrl = `/graphql?query=${encodeURIComponent('query isEmailAvailable { x }')}`
    + `&variables=${encodeURIComponent(JSON.stringify({ email }))}`;
  const cases = [
    { emailFeedback: true, editAgain: false, fails: false },
    { emailFeedback: false, editAgain: false, fails: true },
    { emailFeedback: true, editAgain: true, fails: true },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const { emailFeedback, editAgain, fails } = cases[index];
    // eslint-disable-next-line no-await-in-loop
    const result = await runProbeFixture(context, {
      path: '/checkout',
      timeLimit: '8s',
      properties: ['backendErrorsAreShown'],
      requestBody: JSON.stringify({
        query: 'mutation setGuestEmail { x }', variables: { email },
      }),
      graphql: async (source) => {
        if (source.includes('isEmailAvailable')) {
          await new Promise((resolve) => { setTimeout(resolve, 750); });
        }
        return { errors: [{ message: 'Invalid email format' }] };
      },
      markup: `<div class="dropin-field" id="email-field">
        <input id="customer-email" value="${email}"></div>
        <div class="checkout__billing-form" id="billing"></div>`,
      pageScript: `setTimeout(() => fetch(${JSON.stringify(peerUrl)}), 1400);`,
      afterResponse: `
        document.getElementById(${JSON.stringify(emailFeedback ? 'email-field' : 'billing')})
          .insertAdjacentHTML('beforeend', '<span role="alert">Invalid email</span>');
        ${editAgain ? `
          await new Promise(resolve => setTimeout(resolve, 250));
          document.getElementById('customer-email')
            .dispatchEvent(new Event('input', { bubbles: true }));
          await fetch(${JSON.stringify(peerUrl)});
        ` : ''}
      `,
    });
    const { errors } = result.backend.at(-1);
    assert.equal(result.violations.includes('backendErrorsAreShown'), fails, JSON.stringify({
      emailFeedback, editAgain, errors, output: result.output,
    }));
    assert.equal(
      errors.filter((error) => error.operation === 'isEmailAvailable').length,
      editAgain ? 2 : 1,
    );
    if (!fails) assert.ok(errors.every((error) => error.shown));
  }
});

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
  if (!showHint) {
    const [violation] = result.report.violations.filter(({ property }) => (
      property === 'backendErrorsAreShown'));
    assert.equal(violation?.message, `setShippingAddressOnCart: ${phoneRejection}`);
    assert.equal(violation?.feedbackErrors[0].operation, 'setShippingAddressOnCart');
  }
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

const methodFixtureCart = (paid = false) => ({
  is_virtual: false,
  prices: { grand_total: { value: paid ? 15 : 10 } },
  selected_payment_method: { code: 'checkmo' },
  shipping_addresses: [{
    selected_shipping_method: {
      carrier_code: paid ? 'flatrate' : 'freeshipping',
      method_code: paid ? 'flatrate' : 'freeshipping',
      amount: { value: paid ? 5 : 0 },
    },
    available_shipping_methods: [{
      available: true,
      carrier_code: paid ? 'flatrate' : 'freeshipping',
      method_code: paid ? 'flatrate' : 'freeshipping',
    }],
  }],
});

const methodFixtureMarkup = `
  <script>sessionStorage.setItem('bombadil-checkout-prepared', String(Date.now()));</script>
  <input id="shipping_city" value="Austin">
  <label><input type="radio" name="shipping-method" value="freeshipping - freeshipping" checked>
    Free</label>
  <label><input type="radio" name="payment-method" value="checkmo" checked>Check</label>
  <div class="cart-order-summary__total">Total $10.00</div>
  <span class="checkout-estimate-shipping__price">$0.00</span>`;

const methodActionSource = `
  import { pendingMethodRejections, methodReadbackState, verifyRejectedMethod }
    from ${JSON.stringify(fileURLToPath(new URL('checkout-method-actions.mjs', import.meta.url)))};
  import { extract } from '@antithesishq/bombadil/browser';
  const progress = extract(({window}) => ({
    pending: pendingMethodRejections(window).length,
    running: methodReadbackState(window).running,
  }));
  export const tick = actions(() => progress.current.pending && !progress.current.running
    ? [verifyRejectedMethod()] : [pause()]);
`;

test('rejected methods are compared with independent Commerce reads, not the stale page cart', async (context) => {
  const cases = [
    { fresh: methodFixtureCart(), failed: false },
    { fresh: methodFixtureCart(), failed: false, customer: true },
    { fresh: methodFixtureCart(true), failed: true },
    {
      fresh: {
        ...methodFixtureCart(true),
        shipping_addresses: [{
          ...methodFixtureCart(true).shipping_addresses[0], selected_shipping_method: null,
        }],
      },
      failed: true,
    },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const { fresh, failed, customer = false } = cases[index];
    // eslint-disable-next-line no-await-in-loop
    const result = await runProbeFixture(context, {
      path: '/checkout',
      timeLimit: '7s',
      properties: ['rejectedMethodsMatchFreshCart', 'rejectedMethodReadbackCompletes'],
      requestBody: 'mutation setShippingMethodsOnCart { x }',
      markup: methodFixtureMarkup,
      pageScript: `
        import { setEndpoint } from '/scripts/__dropins__/storefront-checkout/api.js';
        setEndpoint(location.origin + '/graphql');
        document.cookie = ${JSON.stringify(customer
    ? 'auth_dropin_user_token=fixture-token; path=/'
    : 'DROPIN__CART__CART-ID=fixture-cart; path=/')};
      `,
      graphql: (source) => {
        if (source.includes('BombadilRejectedMethodCart')) {
          return { data: { [customer ? 'customerCart' : 'cart']: fresh } };
        }
        if (source.includes('GUEST_CART_QUERY')) return { data: { cart: methodFixtureCart() } };
        return { errors: [{ message: 'Shipping method is unavailable.' }] };
      },
      afterResponse: `await fetch('/graphql', {
        method: 'POST', body: 'query GUEST_CART_QUERY { x }',
      });`,
      actionSource: methodActionSource,
    });
    assert.equal(result.violations.includes('rejectedMethodsMatchFreshCart'), failed, result.output);
    assert.equal(result.violations.includes('rejectedMethodReadbackCompletes'), false, result.output);
    assert.equal(result.methodChecks.at(-1).checks.length, 1);
    assert.equal(
      result.backend.at(-1).cart.grandTotal.value,
      10,
      'The independent read must not overwrite the stale page cart observation.',
    );
    const reads = result.received.filter((source) => source.includes('BombadilRejectedMethodCart'));
    assert.equal(reads.length, 1);
    if (customer) assert.match(JSON.parse(reads[0]).query, /customerCart/);
    else assert.equal(JSON.parse(reads[0]).variables.id, 'fixture-cart');
    assert.equal(result.report.rejectedMethodChecks, 1);
  }
});

test('failed independent method reads are incomplete coverage, not a matching checkout', async (context) => {
  const result = await runProbeFixture(context, {
    path: '/checkout',
    timeLimit: '6s',
    properties: ['rejectedMethodsMatchFreshCart', 'rejectedMethodReadbackCompletes'],
    requestBody: 'mutation setPaymentMethodOnCart { x }',
    markup: methodFixtureMarkup,
    pageScript: `
      import { setEndpoint } from '/scripts/__dropins__/storefront-checkout/api.js';
      setEndpoint(location.origin + '/graphql');
      document.cookie = 'DROPIN__CART__CART-ID=fixture-cart; path=/';
    `,
    graphql: { errors: [{ message: 'Read failed.' }] },
    actionSource: methodActionSource,
  });
  assert.deepEqual(result.violations, ['rejectedMethodReadbackCompletes']);
  assert.equal(result.methodChecks.at(-1).checks.length, 0);
  assert.match(result.methodChecks.at(-1).error, /read failed|Read failed/i);
  assert.equal(result.report.rejectedMethodChecks, 0);
});

test('an independent method read that hangs fails within its deadline without starting another read', async (context) => {
  let reads = 0;
  const result = await runProbeFixture(context, {
    path: '/checkout',
    timeLimit: '19s',
    properties: ['rejectedMethodsMatchFreshCart', 'rejectedMethodReadbackCompletes'],
    requestBody: 'mutation setShippingMethodsOnCart { x }',
    markup: methodFixtureMarkup,
    pageScript: `
      import { setEndpoint } from '/scripts/__dropins__/storefront-checkout/api.js';
      setEndpoint(location.origin + '/graphql');
      document.cookie = 'DROPIN__CART__CART-ID=fixture-cart; path=/';
    `,
    graphql: async (source) => {
      if (source.includes('BombadilRejectedMethodCart')) {
        reads += 1;
        await new Promise((resolve) => { setTimeout(resolve, 17000); });
        return { data: { cart: methodFixtureCart() } };
      }
      return { errors: [{ message: 'Shipping method is unavailable.' }] };
    },
    actionSource: methodActionSource,
  });
  assert.deepEqual(result.violations, ['rejectedMethodReadbackCompletes']);
  assert.equal(reads, 1);
  assert.equal(result.methodChecks.at(-1).checks.length, 0);
  assert.match(result.methodChecks.at(-1).error, /15 seconds/);
});

test('an address update during independent method readback discards that read and checks again', async (context) => {
  let reads = 0;
  const result = await runProbeFixture(context, {
    path: '/checkout',
    timeLimit: '8s',
    properties: ['rejectedMethodsMatchFreshCart', 'rejectedMethodReadbackCompletes'],
    requestBody: 'mutation setShippingMethodsOnCart { x }',
    markup: methodFixtureMarkup,
    pageScript: `
      import { setEndpoint } from '/scripts/__dropins__/storefront-checkout/api.js';
      setEndpoint(location.origin + '/graphql');
      document.cookie = 'DROPIN__CART__CART-ID=fixture-cart; path=/';
    `,
    graphql: async (source) => {
      if (source.includes('BombadilRejectedMethodCart')) {
        reads += 1;
        const cart = methodFixtureCart(reads > 1);
        await new Promise((resolve) => { setTimeout(resolve, 600); });
        return { data: { cart } };
      }
      if (source.includes('setShippingAddress')) return { data: { cart: methodFixtureCart(true) } };
      return { errors: [{ message: 'Shipping method is unavailable.' }] };
    },
    afterResponse: `
      const timer = setInterval(() => {
        if (!window.bombadilFetchProbe.methodReadback?.reads) return;
        clearInterval(timer);
        setTimeout(async () => {
          const city = document.getElementById('shipping_city');
          city.value = 'Bombadil';
          city.dispatchEvent(new Event('input', { bubbles: true }));
          await fetch('/graphql', {method:'POST', body:'mutation setShippingAddressOnCart { x }'});
          const method = document.querySelector('input[name="shipping-method"]');
          method.value = 'flatrate - flatrate';
          document.querySelector('.cart-order-summary__total').textContent = 'Total $15.00';
          document.querySelector('.checkout-estimate-shipping__price').textContent = '$5.00';
        }, 100);
      }, 20);
    `,
    actionSource: methodActionSource,
  });
  assert.deepEqual(result.violations, [], result.output);
  assert.ok(reads >= 2, 'A read overlapping an address update must be discarded.');
  assert.equal(result.methodChecks.at(-1).checks.length, 1);
});

test('shipping-method race action edits the address before clicking with an address request outstanding', async (context) => {
  const actionsModule = fileURLToPath(new URL('checkout-method-actions.mjs', import.meta.url));
  const result = await runProbeFixture(context, {
    path: '/checkout',
    timeLimit: '7s',
    properties: ['campaignNeverPlacesOrders', 'rejectedMethodReadbackCompletes'],
    graphql: { data: {} },
    markup: `<input id="shipping_city" value="Austin">
      <label><input type="radio" name="shipping-method" value="freeshipping - freeshipping" checked>Free</label>
      <label><input type="radio" name="shipping-method" value="flatrate - flatrate">Flat</label>`,
    pageScript: `
      window.fixtureClicks = 0;
      document.getElementById('shipping_city').addEventListener('input', () => {
        fetch('/graphql', {method:'POST', body:'mutation setShippingAddressOnCart { x }'});
      });
      document.querySelector('input[value="flatrate - flatrate"]').addEventListener('click', () => {
        window.fixtureClicks += 1;
        window.fixtureCity = document.getElementById('shipping_city').value;
        fetch('/graphql', {method:'POST', body:'mutation setShippingMethodsOnCart { x }'});
      });
    `,
    actionSource: `
      import { addressThenShippingMethod } from ${JSON.stringify(actionsModule)};
      import { extract } from '@antithesishq/bombadil/browser';
      const progress = extract(({window}) => ({
        clicks: window.fixtureClicks, city: window.fixtureCity,
      }));
      export const tick = actions(() => progress.current.clicks
        ? [pause()] : [addressThenShippingMethod('shipping_city', 'Bombadil', 'flatrate - flatrate', 0)]);
    `,
  });
  assert.equal(result.progress.at(-1).clicks, 1);
  assert.equal(result.progress.at(-1).city, 'Bombadil');
  assert.equal(result.report.addressMethodRaces, 1);
  assert.ok(result.methodChecks.at(-1).addressMethodRaces[0].addressSavesAtClick
    .includes('shippingaddress'), 'The method click must occur while an address request is outstanding.');
  assert.deepEqual(result.violations, [], result.output);
});

test('shipping-method race action never forces a disabled method or edits its address', async (context) => {
  const actionsModule = fileURLToPath(new URL('checkout-method-actions.mjs', import.meta.url));
  const result = await runProbeFixture(context, {
    path: '/checkout',
    timeLimit: '5s',
    properties: ['campaignNeverPlacesOrders', 'rejectedMethodReadbackCompletes'],
    graphql: { data: {} },
    markup: `<input id="shipping_city" value="Austin">
      <label><input type="radio" name="shipping-method" value="flatrate - flatrate" disabled>Flat</label>`,
    actionSource: `
      import { addressThenShippingMethod } from ${JSON.stringify(actionsModule)};
      import { extract } from '@antithesishq/bombadil/browser';
      const progress = extract(({document}) => ({
        city: document.getElementById('shipping_city').value,
        checked: document.querySelector('input[name="shipping-method"]').checked,
      }));
      export const tick = actions(() =>
        [addressThenShippingMethod('shipping_city', 'Bombadil', 'flatrate - flatrate', 0)]);
    `,
  });
  assert.equal(result.progress.at(-1).city, 'Austin');
  assert.equal(result.progress.at(-1).checked, false);
  assert.equal(result.report.addressMethodRaces, 0);
  assert.deepEqual(result.violations, [], result.output);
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

[false, true].forEach((swarm) => test(`real ${swarm ? 'swarm ' : ''}fuzz campaign mutates checkout in isolated browser profiles without submitting forms`, {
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
    const checkout = new URL(request.url, 'http://localhost').pathname === '/checkout';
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
    '--allow-url', `${origin}/checkout?*`,
    `${origin}/checkout${swarm ? '?bombadil-swarm=random' : ''}`, specification,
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
  if (!swarm) {
    assert.ok(summary.uniqueInputs > 1, 'Real traces must contain distinct field/value pairs.');
  }
  assert.ok(summary.exploredRuns > 0);
  assert.equal(summary.inspectionErrors.length, 0);
  assert.equal(summary.violations.length, 0);
  assert.equal(summary.orderAttempts, 0);
  assert.equal(summary.ordersObserved, 0);
  assert.deepEqual(summary.forbiddenPaths, []);
  assert.equal(submissions, 0);
  assert.equal(backendRequests, 0);
  if (swarm) {
    assert.ok(
      Object.values(summary.profiles).some((profile) => profile.uiTransitions > 0),
      'Swarm traces must contain actual UI changes, including toggle-only profiles.',
    );
    const explored = summary.perRun.filter((run) => run.mutations > 0);
    assert.ok(explored.length > 0);
    assert.ok(explored.every((run) => Object.hasOwn(swarmProfiles, run.profile)));
    assert.ok(explored.every((run) => run.actionKinds.includes('chooseCheckoutSwarm')));
    assert.ok(explored.every((run) => !run.actionKinds.some((name) => /ThenPlaceOrder/.test(name))));
  }
}));
