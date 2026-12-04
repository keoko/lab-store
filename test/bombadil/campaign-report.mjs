import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { orderCheckoutProblems } from './checkout-fuzz-policy.mjs';
import { feedbackViolationErrors } from './checkout-feedback-policy.mjs';
import { observedCheckoutValues } from './swarm-policy.mjs';

const binary = fileURLToPath(new URL('../../node_modules/.bin/bombadil', import.meta.url));
const mutationNames = new Set([
  'fuzzCheckoutField', 'fuzzCheckoutFieldAndHold', 'fuzzCheckoutToggle', 'fuzzCheckoutRegion', 'fuzzCheckoutMethod', 'restoreCheckoutFields',
  'fuzzEmailThenPlaceOrder', 'fuzzCheckoutThenPlaceOrder', 'fuzzCheckoutCountry',
  'fuzzAddressThenShippingMethod',
]);

export function createRunReport(trace) {
  return {
    trace,
    states: 0,
    actions: 0,
    mutations: 0,
    checkoutReached: false,
    freshBrowser: null,
    orderAttempts: 0,
    ordersObserved: 0,
    // Highest blocked order request count seen per page.
    blockedOrders: new Map(),
    checkoutRaceOrders: new Map(),
    rejectedMethodChecks: new Map(),
    addressMethodRaces: new Map(),
    inputPairs: new Set(),
    recentInputs: [],
    actionKinds: new Set(),
    paths: new Set(),
    violations: new Map(),
    profile: 'mixed',
    uiTransitions: 0,
    serverTransitions: 0,
    previousUi: null,
    previousServer: null,
    previousPage: null,
    pageTimes: new Map(),
  };
}

function messages(value) {
  if (!value || typeof value !== 'object') return [];
  return [
    ...(typeof value.message === 'string' ? [value.message] : []),
    ...Object.values(value).flatMap(messages),
  ];
}

export function recordTraceState(report, row) {
  report.states += 1;
  const { metadata } = row;
  const path = new URL(metadata.state.url).pathname;
  report.paths.add(path);
  if (path === '/checkout') report.checkoutReached = true;
  const { action } = metadata;
  const snapshots = new Map(metadata.snapshots.map(({ name, value }) => [name, value]));
  const swarm = snapshots.get('swarmState');
  if (swarm) report.profile = swarm.profile || 'unselected';
  const backend = snapshots.get('backend');
  if (backend) {
    if (Number.isFinite(backend.now)) {
      const times = report.pageTimes.get(backend.page) || { first: backend.now, last: backend.now };
      times.last = backend.now;
      report.pageTimes.set(backend.page, times);
    }
    const ui = observedCheckoutValues(snapshots.get('campaignState'));
    const server = JSON.stringify({
      cart: backend.cart,
      addresses: backend.addresses
        ? { billing: backend.addresses.billing, shipping: backend.addresses.shipping } : null,
    });
    const prepared = snapshots.get('checkoutState')?.prepared;
    if (prepared && path === '/checkout' && backend.page === report.previousPage) {
      if (ui !== null && report.previousUi !== null && ui !== report.previousUi) {
        report.uiTransitions += 1;
      }
      if (report.previousServer !== null && server !== report.previousServer) {
        report.serverTransitions += 1;
      }
    }
    report.previousUi = prepared ? ui : null;
    report.previousServer = prepared ? server : null;
    report.previousPage = backend.page;
  }
  if (action) {
    report.actions += 1;
    const name = action.Custom?.name || (typeof action === 'string' ? action : Object.keys(action)[0]);
    report.actionKinds.add(name);
    if (mutationNames.has(name)) report.mutations += 1;
    if (['fuzzCheckoutField', 'fuzzCheckoutFieldAndHold', 'fuzzCheckoutMethod',
      'fuzzCheckoutThenPlaceOrder', 'fuzzCheckoutCountry', 'fuzzAddressThenShippingMethod'].includes(name)) {
      report.inputPairs.add(JSON.stringify(action.Custom.arguments));
      report.recentInputs = [...report.recentInputs, action.Custom.arguments].slice(-5);
    }
    if (name === 'placeOneOfflineTestOrder') report.orderAttempts += 1;
  }
  metadata.snapshots.filter((snapshot) => snapshot.name === 'checkoutState').forEach(({ value }) => {
    if (report.freshBrowser === null) {
      report.freshBrowser = !value.seeded && !value.prepared && !value.attempted
        && !value.orderNumber && !value.quantity;
    }
    if (value.attempted) report.orderAttempts = Math.max(1, report.orderAttempts);
    const observed = Math.max(value.orderCount || 0, value.orderNumber ? 1 : 0);
    report.ordersObserved = Math.max(report.ordersObserved, observed);
  });
  metadata.snapshots.filter((snapshot) => snapshot.name === 'backend').forEach(({ value }) => {
    if (!value?.page || !value.blockedOrderCount) return;
    report.blockedOrders.set(value.page, Math.max(
      report.blockedOrders.get(value.page) || 0,
      value.blockedOrderCount,
    ));
    (value.blockedOrders || []).filter((order) => ['address', 'method'].includes(order.kind))
      .forEach((order) => {
        const key = `${value.page}:${order.at}`;
        const previous = report.checkoutRaceOrders.get(key);
        const known = order.cart || {};
        report.checkoutRaceOrders.set(key, {
          kind: order.kind,
          addressKnown: Boolean(known.shippingAddress || known.billingAddress)
            || previous?.addressKnown,
          methodKnown: ('shipping' in known || 'payment' in known) || previous?.methodKnown,
        });
      });
  });
  metadata.snapshots.filter((snapshot) => snapshot.name === 'rejectedMethodChecks')
    .forEach(({ value }) => {
      (value.checks || []).forEach((check) => {
        report.rejectedMethodChecks.set(`${value.page}:${check.at}`, check);
      });
      (value.addressMethodRaces || []).forEach((race) => {
        report.addressMethodRaces.set(`${value.page}:${race.at}`, race);
      });
    });
  metadata.violations.forEach((violation) => {
    const feedbackErrors = feedbackViolationErrors(violation.violation);
    const checkoutProblems = (backend?.blockedOrders || []).flatMap((order) => (
      orderCheckoutProblems(order).map((problem) => `${order.kind || 'order'}: ${problem}`)
    ));
    let details = messages(violation.violation);
    if (['backendErrorsAreShown', 'addressErrorsAreShown'].includes(violation.name)
      && feedbackErrors.length) {
      details = feedbackErrors.map((error) => `${error.operation}: ${error.messages.join(' | ')}`);
    }
    if (violation.name === 'placeOrderUsesShownCheckout' && checkoutProblems.length) {
      details = checkoutProblems;
    }
    const methodChecks = metadata.snapshots.find((snapshot) => snapshot.name === 'rejectedMethodChecks')?.value;
    if (violation.name === 'rejectedMethodsMatchFreshCart') {
      details = (methodChecks?.checks || []).flatMap((check) => check.differences);
    }
    if (violation.name === 'rejectedMethodReadbackCompletes' && methodChecks?.error) {
      details = [methodChecks.error];
    }
    const detail = [...new Set(details)].join('; ') || 'Property condition failed';
    const key = JSON.stringify([violation.name, detail]);
    const entry = report.violations.get(key) || {
      property: violation.name,
      message: detail,
      reports: 0,
      firstState: row.index,
      recentInputs: report.recentInputs,
      ...(feedbackErrors.length ? { feedbackErrors } : {}),
      diagnostics: metadata.snapshots.find((snapshot) => snapshot.name === 'loadDiagnostics')
        ?.value || null,
    };
    entry.reports += 1;
    report.violations.set(key, entry);
  });
}

export function combineRunReports(reports, inspectionErrors = []) {
  const rejectedMethodChecks = reports
    .reduce((sum, report) => sum + report.rejectedMethodChecks.size, 0);
  const activity = (group) => {
    const seconds = group.reduce((sum, report) => sum + [...report.pageTimes.values()]
      .reduce((total, { first, last }) => total + Math.max(0, last - first) / 1000, 0), 0);
    const uiTransitions = group.reduce((sum, report) => sum + report.uiTransitions, 0);
    const serverTransitions = group.reduce((sum, report) => sum + report.serverTransitions, 0);
    const violations = new Set(group.flatMap((report) => [...report.violations.keys()])).size;
    return {
      observedSeconds: Math.round(seconds * 100) / 100,
      uiTransitions,
      serverTransitions,
      uiTransitionsPerMinute: seconds ? (uiTransitions * 60) / seconds : null,
      serverTransitionsPerMinute: seconds ? (serverTransitions * 60) / seconds : null,
      distinctViolations: violations,
      violationsPerMinute: seconds ? (violations * 60) / seconds : null,
    };
  };
  return {
    ...activity(reports),
    profiles: Object.fromEntries([...new Set(reports.map((report) => report.profile))]
      .map((profile) => {
        const group = reports.filter((report) => report.profile === profile);
        return [profile, {
          runs: group.length,
          exploredRuns: group.filter((report) => report.mutations > 0).length,
          changedRuns: group.filter((report) => report.uiTransitions > 0).length,
          ...activity(group),
        }];
      })),
    runs: reports.length,
    states: reports.reduce((sum, report) => sum + report.states, 0),
    actions: reports.reduce((sum, report) => sum + report.actions, 0),
    mutations: reports.reduce((sum, report) => sum + report.mutations, 0),
    uniqueInputs: new Set(reports.flatMap((report) => [...report.inputPairs])).size,
    checkoutRuns: reports.filter((report) => report.checkoutReached).length,
    exploredRuns: reports.filter((report) => report.mutations > 0).length,
    freshBrowserRuns: reports.filter((report) => report.freshBrowser === true).length,
    orderAttempts: reports.reduce((sum, report) => sum + report.orderAttempts, 0),
    ordersObserved: reports.reduce((sum, report) => sum + report.ordersObserved, 0),
    blockedOrders: reports.reduce((sum, report) => sum
      + [...report.blockedOrders.values()].reduce((total, count) => total + count, 0), 0),
    rejectedMethodChecks,
    addressMethodRaces: reports.reduce((sum, report) => sum + report.addressMethodRaces.size, 0),
    checkoutRaceOrders: reports.flatMap((report) => [...report.checkoutRaceOrders.values()])
      .reduce((counts, order) => ({
        ...counts,
        [order.kind]: counts[order.kind] + 1,
        addressKnown: counts.addressKnown + Number(Boolean(order.addressKnown)),
        methodKnown: counts.methodKnown + Number(Boolean(order.methodKnown)),
      }), {
        address: 0, method: 0, addressKnown: 0, methodKnown: 0,
      }),
    forbiddenPaths: [...new Set(reports.flatMap((report) => [...report.paths]
      .filter((path) => !['/cart', '/checkout'].includes(path))))],
    violations: reports.flatMap((report) => [...report.violations.values()]
      .map((violation) => ({ trace: report.trace, ...violation }))),
    inspectionErrors,
    firstTrace: reports.find((report) => report.violations.size > 0)?.trace
      || reports[0]?.trace || null,
    perRun: reports.map((report) => ({
      trace: report.trace,
      states: report.states,
      actions: report.actions,
      mutations: report.mutations,
      uniqueInputs: report.inputPairs.size,
      actionKinds: [...report.actionKinds],
      paths: [...report.paths],
      freshBrowser: report.freshBrowser,
      profile: report.profile,
      ...activity([report]),
    })),
  };
}

async function inspectTrace(trace) {
  const report = createRunReport(trace);
  const child = spawn(binary, ['trace', trace, '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (data) => { stderr = (stderr + data.toString()).slice(-4000); });
  const completion = new Promise((resolve) => {
    child.once('error', (error) => resolve(error.message));
    child.once('close', (code) => resolve(code === 0 ? null : stderr || `Trace reader exited ${code}.`));
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let parseError = null;
  try {
    // Stream each trace rather than buffering screenshots and snapshots in memory.
    // eslint-disable-next-line no-restricted-syntax
    for await (const line of lines) {
      if (line.trim()) recordTraceState(report, JSON.parse(line));
    }
  } catch (error) {
    parseError = error.message;
    child.kill('SIGTERM');
  }
  const error = parseError || await completion;
  if (error) throw new Error(error);
  return report;
}

export async function summarizeCampaign(directory) {
  const files = (await readdir(directory)).filter((name) => /^trace-\d+\.bin$/.test(name))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
  const reports = [];
  const errors = [];
  for (let index = 0; index < files.length; index += 1) {
    const trace = fileURLToPath(new URL(files[index], directory));
    try {
      // Inspect serially so long campaigns do not load all traces into memory.
      // eslint-disable-next-line no-await-in-loop
      reports.push(await inspectTrace(trace));
    } catch (error) {
      errors.push({ trace, error: error.message });
    }
  }
  return combineRunReports(reports, errors);
}
