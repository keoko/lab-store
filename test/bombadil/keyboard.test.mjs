import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdir, mkdtemp, readFile, rm, writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { keyboardCartOptions, keyboardRunProblems } from './keyboard-policy.mjs';
import { parseOptions } from './policy.mjs';
import { buildArguments, selectSpecification } from './invocation.mjs';

const root = new URL('../../', import.meta.url);
const binary = fileURLToPath(new URL('node_modules/.bin/bombadil', root));

test('keyboard mode is opt-in, no-order and limited to guest cart/checkout dialogs', () => {
  const options = parseOptions(['--scope', 'checkout', '--allow-cart', '--keyboard']);
  assert.equal(selectSpecification(options), 'keyboard-specification.mjs');
  const args = buildArguments(options, '/tmp/trace.bin', selectSpecification(options));
  assert.equal(new URL(args.at(-2)).searchParams.get('bombadil-keyboard'), 'checkout');
  assert.equal(args.includes('fuzz'), false);
  [
    ['--keyboard'], ['--allow-cart', '--keyboard'],
    ['--scope', 'cart', '--keyboard'],
    ['--scope', 'checkout', '--allow-cart', '--keyboard', '--allow-order'],
    ['--scope', 'checkout', '--allow-cart', '--keyboard', '--customer', 'signin'],
    ['--scope', 'checkout', '--allow-cart', '--keyboard', '--fuzz'],
    ['--scope', 'checkout', '--allow-cart', '--keyboard', '--coupon-code', 'CODE'],
  ].forEach((input) => assert.throws(() => parseOptions(input), input.join(' ')));
  assert.equal(parseOptions(['--scope', 'cart', '--allow-cart', '--keyboard']).scope, 'cart');
  assert.ok(keyboardRunProblems({}).length > 0);
  assert.deepEqual(keyboardRunProblems({
    opened: 1, escaped: 1, restored: 1, cycles: 1, tabs: 3, visited: 2,
  }), []);
});

test('cart keyboard setup selects configurable option UIDs rather than adding the child as a simple product', () => {
  const product = {
    options: [
      { label: 'Color', items: [{ id: 'blue', label: 'Blue' }, { id: 'red', label: 'Red' }] },
      { label: 'Size', items: [{ id: 'medium', label: 'M' }, { id: 'small', label: 'S' }] },
    ],
  };
  assert.deepEqual(keyboardCartOptions(product), ['red', 'small']);
  assert.throws(() => keyboardCartOptions(null), /unavailable/);
  assert.throws(() => keyboardCartOptions({ options: [] }), /unavailable/);
});

test('real keyboard actions exercise the shared modal and detect broken focus/Escape contracts', {
  timeout: 180000,
}, async (context) => {
  const parent = new URL('.bombadil/', root);
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(`${fileURLToPath(parent)}keyboard-fixture-`);
  context.after(() => rm(directory, { recursive: true, force: true }));
  const specification = `${directory}/specification.mjs`;
  await writeFile(specification, `
    export { keyboardExploration, dialogKeyboardContract, keyboardNeverPlacesOrders }
      from ${JSON.stringify(fileURLToPath(new URL('keyboard-specification.mjs', import.meta.url)))};
  `);
  const modal = await readFile(new URL('blocks/modal/modal.js', root), 'utf8');
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/javascript');
    if (request.url === '/blocks/modal/modal.js') { response.end(modal); return; }
    if (request.url === '/scripts/aem.js') {
      response.end(`export const loadCSS = async () => {};
        export const buildBlock = name => Object.assign(document.createElement('div'), {className:name});`);
      return;
    }
    if (request.url === '/tools.js') {
      response.end('export const Render = {unmount() {}};');
      return;
    }
    const bug = new URL(request.url, 'http://localhost').searchParams.get('bug') || '';
    response.setHeader('Content-Type', 'text/html');
    response.end(`<html><head><script type="importmap">{"imports":{
      "@dropins/tools/lib.js":"/tools.js"
    }}</script></head><body>
      <button id="outside">Outside</button><main>
      <button class="checkout-login-form__link">Sign in</button>
      <input id="customer-email" value="test@example.invalid"></main>
      <script type="module">
        import createModal from '/blocks/modal/modal.js';
        window.hlx = {codeBasePath:''};
        sessionStorage.setItem('bombadil-checkout-prepared', Date.now());
        document.querySelector('.checkout-login-form__link').onclick = async () => {
          const content = document.createElement('div');
          content.innerHTML = '<input aria-label="Email"><input aria-label="Password">';
          const modal = await createModal([content]);
          const dialog = modal.block.querySelector('dialog');
          if (${JSON.stringify(bug)} === 'escape') {
            dialog.addEventListener('cancel', event => event.preventDefault());
          }
          if (${JSON.stringify(bug)} === 'focus') {
            dialog.showModal = dialog.show.bind(dialog);
            setTimeout(() => document.getElementById('outside').focus(), 400);
          }
          if (${JSON.stringify(bug)} === 'restore') {
            dialog.addEventListener('close', () =>
              setTimeout(() => document.getElementById('outside').focus(), 0));
          }
          modal.showModal();
        };
      </script></body></html>`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  context.after(() => new Promise((resolve) => { server.close(resolve); }));
  const cases = [
    { bug: '', width: 1280 }, { bug: '', width: 768 }, { bug: '', width: 390 },
    { bug: 'focus', width: 1280 }, { bug: 'escape', width: 1280 },
    { bug: 'restore', width: 1280 },
  ];
  for (let index = 0; index < cases.length; index += 1) {
    const { bug, width } = cases[index];
    const trace = `${directory}/trace-${index}.bin`;
    // eslint-disable-next-line no-await-in-loop
    const result = await new Promise((resolve, reject) => {
      const child = spawn(binary, [
        'browser', 'test', '--headless', '--time-limit', '8s', '--width', String(width),
        '--height', '844', '--output-path', trace,
        `http://127.0.0.1:${server.address().port}/checkout?bug=${bug}`, specification,
      ], { detached: true });
      let output = '';
      child.stdout.on('data', (data) => { output += data; });
      child.stderr.on('data', (data) => { output += data; });
      const stop = () => {
        if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid, 'SIGKILL');
      };
      const timer = setTimeout(stop, 25000);
      context.after(stop);
      child.once('error', reject);
      child.once('close', (code) => { clearTimeout(timer); resolve({ code, output }); });
    });
    const inspection = spawnSync(binary, ['trace', trace, '--json'], {
      encoding: 'utf8', timeout: 10000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(inspection.status, 0, inspection.error?.message || inspection.stderr);
    const rows = inspection.stdout.trim().split('\n').map(JSON.parse);
    const report = rows.flatMap((row) => row.metadata.snapshots
      .filter(({ name }) => name === 'keyboardReport')).at(-1)?.value;
    assert.ok(report?.opened, result.output);
    if (!bug) assert.deepEqual(keyboardRunProblems(report), [], JSON.stringify(report));
    else {
      const expected = { focus: /Focus escaped/, escape: /Escape did not close/, restore: /restore focus/ };
      assert.match(report.failures.join('; '), expected[bug], JSON.stringify(report));
    }
    assert.equal(result.code, bug ? 2 : 0, result.output);
  }
});
