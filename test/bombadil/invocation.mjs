import { productPaths } from './policy.mjs';
import { pdpProduct } from './pdp-cart-policy.mjs';

export function selectSpecification(options) {
  if (options.keyboard) return 'keyboard-specification.mjs';
  if (options.couponCode) return 'checkout-coupon-specification.mjs';
  if (options.paymentTransitions) return 'checkout-payment-specification.mjs';
  if (options.fuzz) return 'checkout-fuzz-specification.mjs';
  if (options.scope === 'pdp') return 'pdp-cart-specification.mjs';
  if (options.scope === 'checkout') {
    if (options.customer === 'signin') return 'checkout-signin-specification.mjs';
    if (options.customer === 'signout') return 'checkout-signout-specification.mjs';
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
  if (options.scope === 'pdp') patterns = [pdpProduct.path, `${pdpProduct.path}?*`];
  if (options.scope === 'checkout') {
    const paths = options.fuzz || options.keyboard
      ? ['/cart', '/checkout'] : ['/cart', '/checkout', '/order-details'];
    patterns = paths.flatMap((path) => [path, `${path}?*`]);
  }
  // The checkout seed reads its mode from the start URL.
  const start = new URL(options.url);
  if (options.customer !== 'guest') start.searchParams.set('bombadil-customer', options.customer);
  if (options.sku && options.sku !== 'ADB150') start.searchParams.set('bombadil-sku', options.sku);
  if (options.faults) start.searchParams.set('bombadil-faults', '1');
  if (options.paymentTransitions) start.searchParams.set('bombadil-payment-transitions', '1');
  if (options.couponCode) start.searchParams.set('bombadil-coupon-code', options.couponCode);
  if (options.keyboard) start.searchParams.set('bombadil-keyboard', options.scope);
  if (options.swarm) start.searchParams.set('bombadil-swarm', options.swarmProfile);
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
