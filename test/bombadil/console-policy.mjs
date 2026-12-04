export const knownConsoleErrors = [
  'SyntaxError: Unexpected token \'b\', "below-product" is not valid JSON',
  'Configuration could not be loaded.',
];

export function filterConsoleErrors(entries, allowed = []) {
  return entries
    .filter((entry) => entry.level === 'error')
    .map((entry) => ({
      level: entry.level,
      message: entry.args.map((arg) => (
        typeof arg === 'string' ? arg.split('\n')[0] : JSON.stringify(arg)
      )).join(' '),
    }))
    .filter((entry) => !knownConsoleErrors.includes(entry.message)
      && !allowed.includes(entry.message));
}
