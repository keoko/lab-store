// A node:test reporter that flags known gaps (`todo` tests) that now pass, for example after a
// drop-in upgrade fixes one. On GitHub Actions it adds a warning annotation to the run.
export default async function* todoReporter(source) {
  const fixed = [];
  // A reporter consumes the test runner's event stream.
  // eslint-disable-next-line no-restricted-syntax
  for await (const { type, data } of source) {
    if (type === 'test:pass' && data.todo && !data.skip && data.details?.type !== 'suite') {
      fixed.push(`${data.name} (${typeof data.todo === 'string' ? data.todo : 'todo'})`);
    }
  }
  if (fixed.length === 0) return;
  const prefix = process.env.GITHUB_ACTIONS ? '::warning title=Known gap now passes::' : '';
  yield fixed.map((name) => `${prefix}Known drop-in gap now passes; remove its todo and update test/hegel/README.md: ${name}\n`).join('');
}
