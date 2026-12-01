import { displayedAmount } from './checkout-fuzz-policy.mjs';

const addressFields = [
  'firstname', 'lastname', 'company', 'street', 'city', 'postcode',
  'telephone', 'country_code', 'region',
];

const text = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');

function normalizeAddress(address = {}) {
  return Object.fromEntries(addressFields.map((field) => {
    let value = address?.[field];
    if (field === 'street') value = (value || []).map(text).filter(Boolean).join('\n');
    if (field === 'telephone') value = text(value).replace(/[()\s-]/g, '');
    return [field, text(value)];
  }));
}

function cartAddress(address = {}) {
  return {
    firstname: address.firstName,
    lastname: address.lastName,
    company: address.company,
    street: address.street,
    city: address.city,
    postcode: address.postCode,
    telephone: address.telephone,
    country_code: address.country?.code,
    region: address.region?.name,
  };
}

export function captureCheckoutIntent(document, method) {
  const read = (id) => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing checkout field: ${id}`);
    return element.value;
  };
  const address = (prefix) => ({
    firstname: read(`${prefix}_firstname`),
    lastname: read(`${prefix}_lastname`),
    company: document.getElementById(`${prefix}_company`)?.value || '',
    street: [read(`${prefix}_street`)],
    city: read(`${prefix}_city`),
    postcode: read(`${prefix}_postcode`),
    telephone: read(`${prefix}_telephone`),
    country_code: read(`${prefix}_country_code`),
    region: document.getElementById(`${prefix}_region`)?.selectedOptions[0]?.textContent,
  });
  const shipping = document.querySelector('input[name="shipping-method"]:checked');
  const payment = document.querySelector('input[name="payment-method"]:checked');
  if (!shipping || !payment || method?.value !== shipping.value
    || !method.carrier?.title || !method.title) {
    throw new Error('Checkout method selection is missing or has not settled.');
  }
  const items = [...document.querySelectorAll('.checkout__cart-summary .dropin-cart-item')]
    .map((item) => ({
      sku: item.querySelector('[data-testid="cart-list-item-sku"]')?.textContent.trim(),
      quantity: Number.parseFloat(item.querySelector('.dropin-cart-item__quantity__number')?.textContent),
    }));
  const total = displayedAmount(document.querySelector('.cart-order-summary__total')?.textContent);
  if (!items.length || items.some((item) => !item.sku || !Number.isFinite(item.quantity))
    || total === null) {
    throw new Error('Rendered line items or order total are missing.');
  }
  return {
    email: read('customer-email'),
    shipping_address: address('shipping'),
    billing_address: address('billing'),
    shipping_method: `${method.carrier.title} - ${method.title}`,
    shipping_value: shipping.value,
    payment_method: payment.value,
    items,
    total,
  };
}

function differences(expected, actual) {
  const result = [];
  if (text(expected.email) !== text(actual.email)) result.push('email');
  ['shipping_address', 'billing_address'].forEach((key) => {
    const wanted = normalizeAddress(expected[key]);
    const received = normalizeAddress(actual[key]);
    addressFields.forEach((field) => {
      if (wanted[field] !== received[field]) result.push(`${key}.${field}`);
    });
  });
  if (text(expected.shipping_method) !== text(actual.shipping_method)) result.push('shipping_method');
  if (expected.payment_method !== actual.payment_method) result.push('payment_method');
  return result;
}

export function compareCartToIntent(intent, cart) {
  const method = cart?.shippingAddresses?.[0]?.selectedShippingMethod;
  const result = differences(intent, {
    email: cart?.email,
    shipping_address: cartAddress(cart?.shippingAddresses?.[0]),
    billing_address: cartAddress(cart?.billingAddress),
    shipping_method: method && `${method.carrier?.title} - ${method.title}`,
    payment_method: cart?.selectedPaymentMethod?.code,
  });
  if (method?.value !== intent.shipping_value) result.push('shipping_value');
  return result;
}

const lineKeys = (items) => (items || [])
  .map((item) => JSON.stringify([text(item.sku), Number(item.quantity)])).sort();

// The rendered line items (SKU and quantity) and total must be exactly the saved order's.
export function compareOrderToIntent(intent, order, number) {
  const result = differences(intent, {
    ...order,
    payment_method: order?.payment_methods?.length === 1 ? order.payment_methods[0].type : null,
  });
  const ordered = order?.items?.map((item) => ({
    sku: item.product_sku, quantity: item.quantity_ordered,
  }));
  if (JSON.stringify(lineKeys(intent.items)) !== JSON.stringify(lineKeys(ordered))) result.push('items');
  const total = order?.total?.grand_total?.value;
  if (typeof total !== 'number' || Math.abs(total - intent.total) >= 0.005) result.push('total');
  if (!number || order?.number !== number) result.push('number');
  return result;
}

export const orderIntegrityQuery = `query BombadilOrderIntegrity($token: String!) {
  guestOrderByToken(input: { token: $token }) {
    number email shipping_method
    payment_methods { type }
    items { product_sku quantity_ordered }
    total { grand_total { value } }
    shipping_address {
      firstname lastname company street city postcode telephone country_code region
    }
    billing_address {
      firstname lastname company street city postcode telephone country_code region
    }
  }
}`;
