import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  mkdir, mkdtemp, rm, writeFile,
} from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const binary = fileURLToPath(new URL('node_modules/.bin/bombadil', root));
const specification = fileURLToPath(new URL('specification.mjs', import.meta.url));
const brokenCart = { totalQuantity: 1, items: [] };
const emptyCart = { totalQuantity: 0, items: [] };

async function checkProperty(context, mode, expectedCode) {
  const parent = new URL('.bombadil/', root);
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(`${fileURLToPath(parent)}cache-property-`);
  context.after(() => rm(directory, { recursive: true, force: true }));
  const html = `${directory}/fixture.html`;
  const spec = `${directory}/specification.mjs`;
  const trace = `${directory}/trace.bin`;
  const initial = mode === 'malformed' ? '{' : JSON.stringify(brokenCart);
  await writeFile(html, `<html><body><script>
    sessionStorage.setItem('DROPIN__CART__CART__DATA', ${JSON.stringify(initial)});
  </script></body></html>`);
  await writeFile(spec, `
    export { cartCacheIsConsistent } from ${JSON.stringify(specification)};
    import { actions, registerCustomAction } from '@antithesishq/bombadil/browser';
    const pause = registerCustomAction('testPause', async (_document, window) => {
      ${mode === 'transient' ? `
        if (!window.fixtureRepaired) {
          await new Promise(resolve => window.setTimeout(resolve, 1000));
          window.sessionStorage.setItem('DROPIN__CART__CART__DATA',
            ${JSON.stringify(JSON.stringify(emptyCart))});
          window.fixtureRepaired = true;
        }
      ` : ''}
      await new Promise(resolve => window.setTimeout(resolve, 100));
    });
    export const tick = actions(() => [pause()]);
  `);
  const result = spawnSync(binary, [
    'browser', 'test', '--headless', '--time-limit', '5s',
    '--output-path', trace, pathToFileURL(html).href, spec,
  ], { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
  assert.equal(result.status, expectedCode, result.error?.message || result.stdout + result.stderr);
  const inspection = spawnSync(binary, ['trace', trace, '--json'], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(inspection.status, 0, inspection.error?.message || inspection.stderr);
  const rows = inspection.stdout.trim().split('\n').map(JSON.parse);
  const snapshots = rows.flatMap((row) => row.metadata.snapshots.filter((s) => s.name === 'state'));
  if (mode === 'malformed') {
    assert.ok(snapshots.some((s) => s.value.malformedCache));
  } else {
    assert.ok(snapshots.some((s) => s.value.cart?.totalQuantity === 1
      && s.value.cart.items.length === 0), 'The test must observe the inconsistent cache.');
  }
  if (mode === 'transient') {
    assert.ok(snapshots.some((s) => s.value.cart?.totalQuantity === 0));
  }
  const violations = rows.flatMap((row) => row.metadata.violations);
  assert.ok(violations.every((violation) => violation.name === 'cartCacheIsConsistent'));
  assert.equal(violations.length > 0, expectedCode === 2);
}

test('cart-cache property tolerates a mismatch that settles within three seconds', {
  timeout: 30000,
}, (context) => checkProperty(context, 'transient', 0));

test('cart-cache property rejects a mismatch that persists beyond three seconds', {
  timeout: 30000,
}, (context) => checkProperty(context, 'persistent', 2));

test('cart-cache property still rejects malformed JSON', {
  timeout: 30000,
}, (context) => checkProperty(context, 'malformed', 2));
