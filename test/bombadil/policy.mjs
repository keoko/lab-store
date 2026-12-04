import { pdpProduct } from './pdp-cart-policy.mjs';
import { swarmProfiles } from './swarm-policy.mjs';

export const productPaths = [
  '/products/youth-tee/ADB150',
  '/products/recycled-performance-hat/adb174',
];

export const searchCases = [
  '?q=tee',
  '?q=hat',
  '?q=does-not-exist-bombadil',
  '?q=100%25',
  '?q=tee&sort=price_ASC',
  '?q=tee&filter=price%3A0-100',
  '?q=tee&filter=color%3A100%25',
  '?q=tee&page=banana',
  '?q=tee&page=-1',
];

export function isAllowedUrl(url, scope = 'storefront') {
  let paths = ['/search', '/cart', ...productPaths];
  if (scope === 'cart') paths = ['/cart'];
  if (scope === 'checkout') paths = ['/cart', '/checkout', '/order-details'];
  if (scope === 'pdp') paths = [pdpProduct.path];
  return ['http:', 'https:'].includes(url.protocol)
    && ['localhost', '127.0.0.1'].includes(url.hostname)
    && !url.username && !url.password
    && paths.includes(url.pathname);
}

export function assertSandboxConfig(actual, expected) {
  const endpoint = actual?.public?.default?.['commerce-endpoint'];
  if (endpoint !== expected?.public?.default?.['commerce-endpoint']
    || new URL(endpoint).hostname !== 'na1-sandbox.api.commerce.adobe.com') {
    throw new Error('Cart mutations require the configured Commerce sandbox endpoint.');
  }
}

export function cartIsConsistent(cart) {
  if (cart === null) return true;
  if (!Array.isArray(cart.items) || !Number.isInteger(cart.totalQuantity)
    || cart.totalQuantity < 0) return false;
  const quantitiesValid = cart.items.every((item) => Number.isInteger(item?.quantity)
    && item.quantity > 0 && typeof item.uid === 'string' && item.uid.length > 0);
  if (!quantitiesValid) return false;
  const quantity = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  const uniqueItems = new Set(cart.items.map((item) => item.uid));
  return quantitiesValid && quantity === cart.totalQuantity
    && uniqueItems.size === cart.items.length;
}

export function parseOptions(args) {
  const options = {
    url: 'http://localhost:3000/search?q=tee',
    timeLimit: '1m',
    width: '1280',
    height: '900',
    allowCart: false,
    scope: 'storefront',
    allowOrder: false,
    verifyOrderData: false,
    fuzz: false,
    faults: false,
    paymentTransitions: false,
    couponCode: '',
    keyboard: false,
    swarm: false,
    swarmProfile: 'random',
    runTimeLimit: '45s',
    customer: 'guest',
    sku: 'ADB150',
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--allow-cart') {
      options.allowCart = true;
    } else if (arg === '--allow-order') {
      options.allowOrder = true;
    } else if (arg === '--verify-order-data') {
      options.verifyOrderData = true;
    } else if (arg === '--fuzz') {
      options.fuzz = true;
    } else if (arg === '--faults') {
      options.faults = true;
    } else if (arg === '--payment-transitions') {
      options.paymentTransitions = true;
    } else if (arg === '--keyboard') {
      options.keyboard = true;
    } else if (arg === '--swarm') {
      options.swarm = true;
    } else {
      const names = {
        '--url': 'url',
        '--time-limit': 'timeLimit',
        '--width': 'width',
        '--height': 'height',
        '--scope': 'scope',
        '--run-time-limit': 'runTimeLimit',
        '--customer': 'customer',
        '--sku': 'sku',
        '--coupon-code': 'couponCode',
        '--swarm-profile': 'swarmProfile',
      };
      const name = names[arg];
      if (!name || !args[index + 1] || args[index + 1].startsWith('--')) {
        throw new Error(`Invalid option: ${arg}`);
      }
      index += 1;
      options[name] = args[index];
    }
  }
  if (!['storefront', 'cart', 'checkout', 'pdp'].includes(options.scope)) {
    throw new Error('--scope must be storefront, cart, checkout or pdp.');
  }
  if (options.scope === 'checkout' && !options.allowCart) {
    throw new Error('Checkout exploration requires --allow-cart for guest setup.');
  }
  if (options.scope === 'pdp' && !options.allowCart) {
    throw new Error('Product page exploration requires --allow-cart to add to a guest cart.');
  }
  if (options.faults && options.scope !== 'pdp') {
    throw new Error('--faults requires --scope pdp --allow-cart.');
  }
  if (options.allowOrder && (options.scope !== 'checkout' || !options.allowCart)) {
    throw new Error('--allow-order requires --scope checkout --allow-cart.');
  }
  if (options.verifyOrderData && !options.allowOrder) {
    throw new Error('--verify-order-data requires --scope checkout --allow-cart --allow-order.');
  }
  if (options.fuzz && (options.scope !== 'checkout' || !options.allowCart
    || options.allowOrder || options.verifyOrderData)) {
    throw new Error('Fuzz campaigns require --scope checkout --allow-cart and forbid order placement.');
  }
  if ((options.swarm || args.includes('--swarm-profile'))
    && (!options.swarm || !options.fuzz
      || !['random', ...Object.keys(swarmProfiles)].includes(options.swarmProfile))) {
    throw new Error('--swarm requires --fuzz; --swarm-profile must be random, fields, country-methods or navigation.');
  }
  if (options.keyboard && (!['cart', 'checkout'].includes(options.scope) || !options.allowCart
    || options.fuzz || options.allowOrder || options.verifyOrderData
    || options.customer !== 'guest' || options.sku !== 'ADB150'
    || options.couponCode || options.paymentTransitions || options.faults)) {
    throw new Error('--keyboard requires cart or checkout scope, --allow-cart, default guest/SKU and no other scenario or order flags.');
  }
  if (!['guest', 'new', 'signout', 'signin'].includes(options.customer)) {
    throw new Error('--customer must be guest, new, signout or signin.');
  }
  if (options.paymentTransitions && (options.scope !== 'checkout' || !options.allowCart
    || options.allowOrder || options.verifyOrderData || options.fuzz || options.customer !== 'guest'
    || options.sku !== 'ADB150' || options.couponCode)) {
    throw new Error('--payment-transitions requires a single guest checkout run with --allow-cart, default SKU and no orders.');
  }
  if (args.includes('--coupon-code') && (!/^[\w-]{1,50}$/.test(options.couponCode)
    || options.scope !== 'checkout' || !options.allowCart || options.allowOrder
    || options.verifyOrderData || options.fuzz || options.customer !== 'guest'
    || options.sku !== 'ADB150')) {
    throw new Error('--coupon-code requires a plain coupon code and a single guest checkout with --allow-cart, default SKU and no orders.');
  }
  if (['signout', 'signin'].includes(options.customer) && options.fuzz) {
    throw new Error(`--customer ${options.customer} is a single run; it does not support --fuzz.`);
  }
  if (!/^[\w-]{1,64}$/.test(options.sku)) throw new Error('--sku must be a plain product SKU.');
  if ((options.customer !== 'guest' || args.includes('--sku'))
    && (options.scope !== 'checkout' || options.allowOrder)) {
    throw new Error('--customer and --sku require --scope checkout and forbid order placement.');
  }
  if (!options.fuzz && args.includes('--run-time-limit')) {
    throw new Error('--run-time-limit requires --fuzz.');
  }
  if (options.fuzz && !args.includes('--time-limit')) options.timeLimit = '5m';
  if (!args.includes('--url')) {
    if (options.scope === 'cart' || options.scope === 'checkout') {
      options.url = 'http://localhost:3000/cart';
    } else if (options.scope === 'pdp') {
      options.url = `http://localhost:3000${pdpProduct.path}`;
    } else if (options.allowCart) {
      options.url = `http://localhost:3000${productPaths[0]}`;
    }
  }
  if (!isAllowedUrl(new URL(options.url), options.scope)) {
    throw new Error('Use a local URL allowed by the selected scope.');
  }
  if (options.scope === 'checkout' && new URL(options.url).pathname !== '/cart') {
    throw new Error('Checkout runs must start on /cart for guest setup.');
  }
  const duration = (value) => {
    if (!/^[1-9]\d*(s|m)$/.test(value)) {
      throw new Error('Time limits must be positive durations in seconds or minutes.');
    }
    return parseInt(value, 10) * (value.endsWith('m') ? 60 : 1);
  };
  const seconds = duration(options.timeLimit);
  const maxSeconds = options.fuzz ? 3600 : 300;
  if (seconds > maxSeconds) {
    throw new Error(options.fuzz ? 'Campaigns are capped at 60 minutes.' : 'The pilot is capped at five minutes.');
  }
  if (options.fuzz) {
    const runSeconds = duration(options.runTimeLimit);
    if (runSeconds < 15 || runSeconds > 300 || runSeconds > seconds) {
      throw new Error('Individual fuzz runs must be 15s to 5m and no longer than the campaign.');
    }
  }
  if (![options.width, options.height].every((value) => /^[1-9]\d{2,3}$/.test(value))) {
    throw new Error('Viewport dimensions must be between 100 and 9999 pixels.');
  }
  return options;
}
