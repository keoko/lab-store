export const addressFields = ['firstname', 'lastname', 'street', 'city', 'postcode', 'telephone'];
export const checkoutFieldIds = [
  'customer-email',
  ...['shipping', 'billing'].flatMap((prefix) => addressFields.map((field) => `${prefix}_${field}`)),
  'reference-number',
];
export const methodRadioNames = ['shipping-method', 'payment-method'];

export const toggleSelectors = [
  'input[name="checkout-bill-to-shipping-address__checkbox"]',
  '.checkout__terms-and-conditions input[type="checkbox"][name="default"]',
];

export function fieldValues(id) {
  if (!checkoutFieldIds.includes(id)) return [];
  if (id === 'customer-email') {
    return ['', 'not-an-email', 'test@', 'bombadil@example.invalid', 'test+checkout@example.invalid',
      ' test@example.invalid ', `${'a'.repeat(65)}@example.invalid`];
  }
  if (id === 'reference-number') return ['', 'PO-1001', ' ', 'X'.repeat(256)];
  if (id.endsWith('_postcode')) return ['', '0', '78758', '10001', '00000', '12345-6789', 'ABCDE', ' 78758 '];
  if (id.endsWith('_telephone')) return ['', '0', '2025550100', '+1 (202) 555-0100', 'abc', '1'.repeat(32)];
  if (id.endsWith('_street')) return ['', '100 Test Street', '101 Test Street', "12 O'Example Lane", ' ', 'X'.repeat(256)];
  return ['', 'Bombadil', 'Test', "O'Example", 'Austin', ' ', 'A'.repeat(128), 'Cafe\u0301'];
}

export function cartAmountsAreValid(cart) {
  if (cart === null) return true;
  const amounts = [
    cart.subtotal?.excludingTax,
    cart.subtotal?.includingTax,
    cart.total?.excludingTax,
    cart.total?.includingTax,
  ].filter((amount) => amount != null);
  return amounts.every((amount) => typeof amount.value === 'number'
    && Number.isFinite(amount.value) && amount.value >= 0
    && typeof amount.currency === 'string' && amount.currency.length === 3);
}

// Comparable address fields; company is excluded because Commerce returns null or "".
export function addressKey(address) {
  if (!address || typeof address !== 'object' || !('firstname' in address)) return null;
  const street = Array.isArray(address.street) ? address.street.join('\n') : address.street;
  return JSON.stringify([address.firstname, address.lastname, street, address.city,
    address.postcode, address.region?.code ?? null, address.country?.code ?? null,
    address.telephone ?? null].map((value) => (value == null ? null : String(value))));
}

// Full billing and shipping addresses from a cart in a GraphQL body. Partial carts (the
// guest cart query returns only country, region and postcode) yield null.
export function serverAddresses(body) {
  const stack = [body?.data];
  while (stack.length) {
    const node = stack.pop();
    if (node && typeof node === 'object') {
      if ('billing_address' in node && 'shipping_addresses' in node) {
        const billing = addressKey(node.billing_address);
        const shipping = addressKey(node.shipping_addresses?.[0]);
        return billing && shipping ? { billing, shipping } : null;
      }
      stack.push(...Object.values(node));
    }
  }
  return null;
}

// Cart selections and total from a GraphQL body. Only fields present in the response are
// returned: `shipping` is `{code, amount}` ("carrier - method", matching the radio value) or
// null, `payment` is a method code or null, and `grandTotal` is a number or null.
export function serverCart(body) {
  const cart = {};
  const stack = [body?.data];
  while (stack.length) {
    const node = stack.pop();
    if (node && typeof node === 'object') {
      if (!('grandTotal' in cart) && node.prices && 'grand_total' in node.prices) {
        cart.grandTotal = node.prices.grand_total?.value ?? null;
      }
      if (!('payment' in cart) && 'selected_payment_method' in node) {
        cart.payment = node.selected_payment_method?.code || null;
      }
      const address = Array.isArray(node.shipping_addresses) ? node.shipping_addresses[0] : null;
      if (!('shipping' in cart) && address && 'selected_shipping_method' in address) {
        const method = address.selected_shipping_method;
        cart.shipping = method?.carrier_code
          ? { code: `${method.carrier_code} - ${method.method_code}`, amount: method.amount?.value ?? null }
          : null;
      }
      stack.push(...Object.values(node));
    }
  }
  return cart;
}

// "$1,234.50" -> 1234.5, "Free" -> 0, anything else -> null.
export function displayedAmount(text) {
  if (typeof text !== 'string') return null;
  if (/\bfree\b/i.test(text)) return 0;
  const match = text.match(/(-?)[^\d-]*([\d,]+(?:\.\d+)?)/);
  return match ? Number(`${match[1]}${match[2].replace(/,/g, '')}`) : null;
}
