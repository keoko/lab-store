import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { assertSandboxConfig, parseOptions } from './policy.mjs';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { summarizeCampaign } from './campaign-report.mjs';

const root = new URL('../../', import.meta.url);

async function run() {
  const options = parseOptions(process.argv.slice(2));
  const { origin } = new URL(options.url);
  const response = await fetch(`${origin}/config.json`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Cannot load local config.json: HTTP ${response.status}`);
  if (options.allowCart) {
    assertSandboxConfig(
      await response.json(),
      JSON.parse(await readFile(new URL('config.json', root), 'utf8')),
    );
  }

  // The process id keeps concurrent runs started in the same millisecond apart.
  const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`;
  const directory = new URL(`.bombadil/${name}/`, root);
  await mkdir(new URL('.bombadil/', root), { recursive: true });
  await mkdir(directory);
  const trace = fileURLToPath(new URL('trace.bin', directory));
  const spec = fileURLToPath(new URL(
    selectSpecification(options),
    import.meta.url,
  ));
  const args = buildArguments(options, trace, spec);
  await writeFile(new URL('run.json', directory), `${JSON.stringify({ options, args }, null, 2)}\n`);
  console.info(`Bombadil ${options.scope} ${options.allowCart ? 'guest-cart sandbox' : 'read-only'} pilot: ${options.url}`);
  console.info(`Trace and logs: ${fileURLToPath(directory)}`);

  const log = createWriteStream(new URL('run.log', directory));
  // Bombadil runs under an npm wrapper; its own process group lets SIGINT reach the real
  // binary, which then finishes the trace before exiting.
  const child = spawn(fileURLToPath(new URL('node_modules/.bin/bombadil', root)), args, {
    cwd: fileURLToPath(root),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const stop = () => {
    try {
      process.kill(-child.pid, 'SIGINT');
    } catch {
      // Already exited.
    }
  };
  let output = '';
  let readBackDone = false;
  child.stdout.on('data', (data) => {
    process.stdout.write(data);
    log.write(data);
    output = (output + data).slice(-200);
    if (options.verifyOrderData && !readBackDone && output.includes('orderReadBack()')) {
      readBackDone = true;
      stop();
    }
  });
  child.stderr.on('data', (data) => { process.stderr.write(data); log.write(data); });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (exitCode) => resolve(exitCode ?? 1));
  });
  const code = readBackDone ? 0 : status;
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  await new Promise((resolve) => { log.end(resolve); });
  process.exitCode = code;
  if (options.fuzz) {
    const summary = await summarizeCampaign(directory);
    await writeFile(new URL('summary.json', directory), `${JSON.stringify(summary, null, 2)}\n`);
    console.info(`Campaign: ${summary.runs} runs, ${summary.states} captured states, `
      + `${summary.mutations} mutation actions, ${summary.uniqueInputs} distinct field/value pairs.`);
    console.info(`Coverage: ${summary.checkoutRuns} runs reached checkout; `
      + `${summary.exploredRuns} runs mutated checkout; ${summary.orderAttempts} order attempts; `
      + `${summary.blockedOrders} Place order requests blocked in the page.`);
    console.info(`Report: ${fileURLToPath(new URL('summary.json', directory))}`);
    if (!summary.exploredRuns || summary.inspectionErrors.length
      || summary.orderAttempts || summary.ordersObserved || summary.forbiddenPaths.length
      || summary.freshBrowserRuns !== summary.runs) {
      console.error('Campaign incomplete or safety boundary violated; inspect summary.json.');
      process.exitCode = code || 1;
    }
    if (summary.violations.length) process.exitCode = 2;
    if (summary.firstTrace) {
      console.info(`Inspect: npx --no-install bombadil browser inspect "${summary.firstTrace}"`);
    }
  } else {
    console.info(`Inspect: npx --no-install bombadil browser inspect "${trace}"`);
  }
  if (options.verifyOrderData) {
    const inspection = await promisify(execFile)(
      fileURLToPath(new URL('node_modules/.bin/bombadil', root)),
      ['trace', trace, '--json'],
      { timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
    );
    const snapshots = inspection.stdout.trim().split('\n').filter(Boolean)
      .flatMap((line) => JSON.parse(line).metadata.snapshots)
      .filter((snapshot) => snapshot.name === 'checkoutIntegrity');
    const result = snapshots.at(-1)?.value || { status: 'incomplete' };
    await writeFile(new URL('integrity.json', directory), `${JSON.stringify(result, null, 2)}\n`);
    if (result.status !== 'passed') {
      console.error(`Order integrity ${result.status || 'incomplete'}: ${result.error || 'No completed independent readback.'}`);
      process.exitCode = code || 1;
    } else {
      console.info(`Verified persisted order ${result.number} against captured frontend inputs.`);
    }
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
