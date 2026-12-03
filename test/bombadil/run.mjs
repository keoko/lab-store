import { execFile, spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { assertSandboxConfig, parseOptions } from './policy.mjs';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { summarizeCampaign } from './campaign-report.mjs';
import { signInRunProblems } from './checkout-signin-policy.mjs';
import { paymentRunProblems } from './checkout-payment-policy.mjs';
import { couponRunProblems } from './checkout-coupon-policy.mjs';
import { keyboardRunProblems } from './keyboard-policy.mjs';
import { missingSwarmProfiles } from './swarm-policy.mjs';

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
    const race = summary.checkoutRaceOrders;
    console.info(`Rejected-method fresh cart checks: ${summary.rejectedMethodChecks}; `
      + `${summary.addressMethodRaces} shipping-method clicks after address edits.`);
    console.info(`Checkout race requests: ${race.address} after address edits, ${race.method} after method edits; `
      + `${race.addressKnown} had a full server address and ${race.methodKnown} a server method.`);
    if (!options.swarm && (!race.address || !race.method)) {
      console.info('Checkout race coverage incomplete for '
        + `${[!race.address && 'address', !race.method && 'method'].filter(Boolean).join(' and ')} edits.`);
    }
    console.info(`Report: ${fileURLToPath(new URL('summary.json', directory))}`);
    if (options.swarm) {
      Object.entries(summary.profiles).forEach(([profile, activity]) => {
        console.info(`Swarm ${profile}: ${activity.runs} runs; ${activity.uiTransitions} UI `
          + `and ${activity.serverTransitions} server-state transitions; `
          + `${activity.distinctViolations} distinct violations across runs.`);
      });
      const missing = missingSwarmProfiles(summary.profiles, options.swarmProfile);
      if (missing.length) {
        console.error(`Swarm coverage incomplete: no observed UI transitions in ${missing.join(', ')}.`);
        process.exitCode = code || 1;
      }
    }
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
  const lastSnapshot = async (snapshotName) => {
    const inspection = await promisify(execFile)(
      fileURLToPath(new URL('node_modules/.bin/bombadil', root)),
      ['trace', trace, '--json'],
      { timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
    );
    const snapshots = inspection.stdout.trim().split('\n').filter(Boolean)
      .flatMap((line) => JSON.parse(line).metadata.snapshots)
      .filter((snapshot) => snapshot.name === snapshotName);
    return snapshots.at(-1)?.value;
  };
  if (options.keyboard) {
    const report = await lastSnapshot('keyboardReport') || {};
    await writeFile(new URL('keyboard.json', directory), `${JSON.stringify(report, null, 2)}\n`);
    const problems = keyboardRunProblems(report);
    console.info(`Keyboard dialogs: ${report.cycles || 0} completed cycles, `
      + `${report.tabs || 0} Tab presses; see keyboard.json.`);
    if (problems.length) {
      console.error(`Keyboard coverage failed or incomplete: ${problems.join('; ')}`);
      process.exitCode = code || (report.failures?.length ? 2 : 1);
    }
  }
  if (options.scope === 'pdp') {
    const checks = await lastSnapshot('pdpCartChecks') || {};
    await writeFile(new URL('pdp-cart.json', directory), `${JSON.stringify(checks, null, 2)}\n`);
    console.info(`Add to Cart checks: ${checks.checks || 0} (${checks.added || 0} added, `
      + `${checks.rejected || 0} rejected with an alert, ${checks.disabled || 0} with the button disabled, `
      + `${checks.inconclusive || 0} inconclusive); cart emptied ${checks.emptied || 0} time(s).`);
    if (options.faults) {
      const faults = Object.entries(checks.faults || {}).map(([kind, count]) => `${kind} ${count}`);
      console.info(`Injected faults: ${faults.join(', ') || 'none'}.`);
    }
    if (checks.failure) {
      console.error(`Cart differs from the shown selection: ${checks.failure.differences.join(', ')}; see pdp-cart.json.`);
      process.exitCode = code || 2;
    }
    if (checks.cacheFailure) {
      const { fault, differences } = checks.cacheFailure;
      console.error(`Cart cache never matched the backend after an add${fault ? ` with ${fault}` : ''}: ${differences.join(', ')}; see pdp-cart.json.`);
      process.exitCode = code || 2;
    }
    if (!checks.failure && !checks.cacheFailure && !checks.added) {
      console.error('No add to cart was verified; the run proves nothing about added lines.');
      process.exitCode = code || 1;
    }
  }
  if (options.couponCode) {
    const report = await lastSnapshot('couponReport') || {};
    await writeFile(new URL('coupon.json', directory), `${JSON.stringify(report, null, 2)}\n`);
    const problems = couponRunProblems(report);
    console.info(`Checkout coupons: ${Object.keys(report.checks || {}).join(', ') || 'no checks'}; see coupon.json.`);
    if (problems.length) {
      console.error(`Coupon coverage failed or incomplete: ${problems.join('; ')}`);
      process.exitCode = code || (report.error ? 1 : 2);
    }
  }
  if (options.paymentTransitions) {
    const report = await lastSnapshot('paymentReport') || {};
    await writeFile(new URL('payment.json', directory), `${JSON.stringify(report, null, 2)}\n`);
    const problems = paymentRunProblems(report);
    console.info(`Payment transitions: ${Object.keys(report.checks || {}).join(', ') || 'no checks'}; see payment.json.`);
    if (problems.length) {
      console.error(`Payment coverage failed or incomplete: ${problems.join('; ')}`);
      process.exitCode = code || (report.error ? 1 : 2);
    }
  }
  if (options.customer === 'signin') {
    const report = await lastSnapshot('signInReport') || {};
    await writeFile(new URL('signin.json', directory), `${JSON.stringify(report, null, 2)}\n`);
    const problems = signInRunProblems(report);
    console.info(`Checkout sign-in: ${Object.keys(report.checks || {}).join(', ') || 'no checks'}; see signin.json.`);
    if (problems.length) {
      console.error(`Sign-in coverage failed or incomplete: ${problems.join('; ')}`);
      process.exitCode = code || (report.error ? 1 : 2);
    }
  }
  if (options.customer === 'signout') {
    const report = await lastSnapshot('signOutReport') || {};
    await writeFile(new URL('signout.json', directory), `${JSON.stringify(report, null, 2)}\n`);
    const yes = (value) => (value ? 'yes' : 'no');
    console.info(`Sign-out: signed out ${yes(report.signedOut)}, private address typed `
      + `${yes(report.privateTyped)}, guest checkout reached ${yes(report.guestCheckout)}; `
      + `${report.values || 0} customer value(s) checked.`);
    if (report.leaks?.length) {
      const places = [...new Set(report.leaks.map((leak) => leak.where))];
      console.error(`Customer data left after sign-out in: ${places.join(', ')}; see signout.json.`);
      process.exitCode = code || 2;
    }
    const cart = report.cart || {};
    if (cart.checked) {
      console.info(`Customer and guest cart merge: ${cart.differences.length ? 'mismatch' : 'verified'}.`);
      if (cart.differences.length) process.exitCode = 2;
    } else {
      console.error(`Cart preservation incomplete: ${cart.error || 'no completed post-sign-in read'}.`);
      if (process.exitCode !== 2) process.exitCode = code || 1;
    }
    if (!report.signedOut) {
      console.error('The run never signed out; it proves nothing about sign-out.');
      if (process.exitCode !== 2) process.exitCode = code || 1;
    }
  }
  if (options.verifyOrderData) {
    const result = await lastSnapshot('checkoutIntegrity') || { status: 'incomplete' };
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
