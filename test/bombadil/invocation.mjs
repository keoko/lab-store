import { productPaths } from './policy.mjs';

export function selectSpecification(options) {
  if (options.fuzz) return 'checkout-fuzz-specification.mjs';
  if (options.scope === 'checkout') {
    if (options.verifyOrderData) return 'checkout-integrity-specification.mjs';
    return options.allowOrder ? 'checkout-order-specification.mjs' : 'checkout-specification.mjs';
  }
  if (options.scope === 'cart') {
    return options.allowCart ? 'cart-only-guest-specification.mjs' : 'cart-only-specification.mjs';
  }
  return options.allowCart ? 'cart-specification.mjs' : 'specification.mjs';
}

export function buildArguments(options, trace, specification) {
  const { origin } = new URL(options.url);
  let patterns = ['/search', '/cart', ...productPaths].map((path) => `${path}*`);
  if (options.scope === 'cart') patterns = ['/cart', '/cart?*'];
  if (options.scope === 'checkout') {
    const paths = options.fuzz ? ['/cart', '/checkout'] : ['/cart', '/checkout', '/order-details'];
    patterns = paths.flatMap((path) => [path, `${path}?*`]);
  }
  // The checkout seed reads its mode from the start URL.
  const start = new URL(options.url);
  if (options.customer === 'new') start.searchParams.set('bombadil-customer', 'new');
  if (options.sku && options.sku !== 'ADB150') start.searchParams.set('bombadil-sku', options.sku);
  return [
    'browser', options.fuzz ? 'fuzz' : 'test', '--headless',
    ...(options.verifyOrderData ? ['--exit-on-violation'] : []),
    ...(options.fuzz ? [
      '--time-limit-fuzz', options.timeLimit,
      '--time-limit-run', options.runTimeLimit,
      '--parallelism', '1',
    ] : ['--time-limit', options.timeLimit]),
    '--width', options.width, '--height', options.height,
    '--output-path', trace,
    ...patterns.flatMap((pattern) => ['--allow-url', `${origin}${pattern}`]),
    start.href, specification,
  ];
}
