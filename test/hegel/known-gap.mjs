import assert from 'node:assert/strict';

// Runs a test that reproduces a known drop-in gap. It passes only while `run` fails on the
// assertion that shows the gap: it fails once the gap is fixed, and rethrows any other error,
// so a broken harness can't pass for a known gap.
export async function knownGap(run, expected) {
  let error;
  try {
    await run();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'The known gap no longer reproduces: make this a regular test and update test/hegel/README.md');
  // Node appends the diff to custom assertion messages; match the message line only.
  const [message] = String(error.message).split('\n');
  if (!(error instanceof assert.AssertionError) || !expected.test(message)) throw error;
}
