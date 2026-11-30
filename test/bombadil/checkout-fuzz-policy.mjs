export const addressFields = ['firstname', 'lastname', 'street', 'city', 'postcode', 'telephone'];
export const checkoutFieldIds = [
  'customer-email',
  ...['shipping', 'billing'].flatMap((prefix) => addressFields.map((field) => `${prefix}_${field}`)),
];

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

// Server-side rejections caused deliberately by the input corpus, keyed to candidate fields.
// The required-lastname message does not name the address, so both forms are candidates.
export const serverValidationErrors = {
  'FetchError: Email is invalid': ['customer-email'],
  'FetchError: The shipping address contains invalid data: Invalid Phone Number. Please use 0-9, +, -, (, ), ., / and space.': ['shipping_telephone'],
  'FetchError: "lastname" is required. Enter and try again.': ['shipping_lastname', 'billing_lastname'],
};

// True only when the current value breaks the rule the server reported, so stale
// rejections arriving after a repair or a different value do not require feedback.
export function breaksServerRule(id, value) {
  if (typeof value !== 'string') return false;
  if (id === 'customer-email') {
    const parts = value.trim().split('@');
    return parts.length !== 2 || parts[0].length > 64 || !/^\S+@\S+\.\S+$/.test(value.trim());
  }
  if (id === 'shipping_telephone') return /[^0-9+\-(). /\s]/.test(value);
  if (id.endsWith('_lastname')) return value.trim() === '';
  return false;
}
