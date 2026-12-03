import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseOptions } from './policy.mjs';
import { buildArguments, selectSpecification } from './invocation.mjs';
import { combineRunReports, createRunReport, recordTraceState } from './campaign-report.mjs';
import { missingSwarmProfiles, swarmAllows } from './swarm-policy.mjs';

const campaign = ['--scope', 'checkout', '--allow-cart', '--fuzz'];

test('swarm profiles require explicit campaigns and preserve order and route boundaries', () => {
  const options = parseOptions([...campaign, '--swarm', '--swarm-profile', 'fields']);
  const args = buildArguments(options, '/tmp/trace.bin', selectSpecification(options));
  assert.equal(new URL(args.at(-2)).searchParams.get('bombadil-swarm'), 'fields');
  assert.equal(args[1], 'fuzz');
  assert.ok(args.filter((_value, index) => args[index - 1] === '--allow-url')
    .every((url) => !url.includes('order')));
  [
    ['--swarm'], [...campaign, '--swarm-profile', 'fields'],
    [...campaign, '--swarm', '--swarm-profile', 'unknown'],
    [...campaign, '--swarm', '--allow-order'],
  ].forEach((input) => assert.throws(() => parseOptions(input), input.join(' ')));
  assert.equal(swarmAllows('mixed', 'checkoutOrder'), true);
  assert.equal(swarmAllows('fields', 'field'), true);
  assert.equal(swarmAllows('fields', 'navigate'), false);
  assert.equal(swarmAllows('country-methods', 'country'), true);
  assert.equal(swarmAllows('navigation', 'field'), false);
  assert.equal(swarmAllows(null, 'field'), false);
  assert.deepEqual(missingSwarmProfiles({ fields: { exploredRuns: 1, changedRuns: 0 } }, 'fields'), ['fields']);
  assert.deepEqual(missingSwarmProfiles({ fields: { changedRuns: 1 } }, 'random'), ['country-methods', 'navigation']);
});

test('swarm reports count observed changes, not repeated snapshots or attempted edits', () => {
  const report = createRunReport('trace.bin');
  const record = (now, value, serverValue, page = 'page1') => recordTraceState(report, {
    index: now,
    metadata: {
      state: { url: 'http://localhost:3000/checkout' },
      action: { Custom: { name: 'fuzzCheckoutField', arguments: ['shipping_city', value] } },
      violations: [],
      snapshots: [
        { name: 'swarmState', value: { profile: 'fields' } },
        { name: 'checkoutState', value: { prepared: true } },
        { name: 'campaignState', value: { path: '/checkout', fieldValues: { shipping_city: value } } },
        { name: 'backend', value: { page, now, cart: { city: serverValue } } },
      ],
    },
  });
  record(0, 'Austin', 'Austin');
  record(1000, 'Austin', 'Austin');
  record(2000, 'Dallas', 'Austin');
  record(3000, 'Dallas', 'Dallas');
  record(0, 'Houston', 'Houston', 'page2');
  const result = combineRunReports([report]);
  assert.equal(result.mutations, 5);
  assert.equal(result.uiTransitions, 1);
  assert.equal(result.serverTransitions, 1);
  assert.equal(result.profiles.fields.observedSeconds, 3);
  assert.equal(result.profiles.fields.changedRuns, 1);
  assert.deepEqual(missingSwarmProfiles(result.profiles, 'fields'), []);
  assert.equal(result.profiles.fields.uiTransitionsPerMinute, 20);
  assert.equal(result.perRun[0].profile, 'fields');
  assert.equal(combineRunReports([]).uiTransitionsPerMinute, null);
});
