import assert from 'node:assert/strict';

// Passes only if `run` fails on an assertion whose message line matches `expected`; rethrows
// any other error, so a broken harness can't pass for the expected failure.
async function failsWith(run, expected, notFailing) {
  let error;
  try {
    await run();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, notFailing);
  // Node appends the diff to custom assertion messages; match the message line only.
  const [message] = String(error.message).split('\n');
  if (!(error instanceof assert.AssertionError) || !expected.test(message)) throw error;
}

// Runs a test that reproduces a known drop-in gap. It passes only while `run` fails on the
// assertion that shows the gap, and fails once the gap is fixed.
export const knownGap = (run, expected) => failsWith(run, expected, 'The known gap no longer reproduces: make this a regular test and update test/hegel/README.md');

// Runs a property against a drop-in with a seeded fault. It passes only if the property
// fails on the assertion that should catch the fault.
export const detects = (run, expected) => failsWith(run, expected, 'The property no longer detects the seeded fault');
