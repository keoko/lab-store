export const addressFields = ['firstname', 'lastname', 'street', 'city', 'postcode', 'telephone'];
export const checkoutFieldIds = [
  'customer-email',
  ...['shipping', 'billing'].flatMap((prefix) => addressFields.map((field) => `${prefix}_${field}`)),
  'reference-number',
];
export const methodRadioNames = ['shipping-method', 'payment-method'];
export const savedAddressRadioNames = ['selectedShippingAddress', 'selectedBillingAddress'];

export const toggleSelectors = [
  'input[name="checkout-bill-to-shipping-address__checkbox"]',
  '.checkout__terms-and-conditions input[type="checkbox"][name="default"]',
  '.checkout__shipping-form input[type="checkbox"][name="saveAddressBook"]',
  '.checkout__billing-form input[type="checkbox"][name="saveAddressBook"]',
];

export function captureCheckoutForm(document) {
  const visible = (element) => element && !element.disabled
    && !element.closest('[hidden], [inert]') && element.getBoundingClientRect().height > 0;
  const shown = (selector) => [...document.querySelectorAll(selector)].some(visible);
  const address = (kind) => {
    if (!visible(document.getElementById(`${kind}_firstname`))) return null;
    const value = (field) => document.getElementById(`${kind}_${field}`)?.value ?? '';
    const region = document.getElementById(`${kind}_region`);
    const scope = `.checkout__${kind}-form`;
    return {
      ...Object.fromEntries(['firstname', 'lastname', 'company', 'city', 'postcode',
        'telephone', 'vat_id'].map((field) => [field, value(field)])),
      street: [value('street'), value('street_multiline_2')],
      country: value('country_code'),
      region: region?.tagName === 'SELECT' ? region.value.split(',')[0] : region?.value ?? '',
      regionIsCode: region?.tagName === 'SELECT',
      valid: [...document.querySelectorAll(`${scope} input, ${scope} select`)]
        .every((element) => element.validity.valid
          && !(element.getAttribute('aria-required') === 'true' && element.value === ''))
        && !shown(`${scope} .dropin-field__hint--error`),
    };
  };
  const email = document.getElementById('customer-email');
  return {
    email: visible(email) ? { value: email.value, valid: email.validity.valid } : null,
    shipping: address('shipping'),
    billing: address('billing'),
    billToShipping: document.querySelector(toggleSelectors[0])?.checked ?? null,
  };
}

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

// The same comparable fields for a saved customer address (address book format).
export function savedAddressKey(address) {
  if (!address || typeof address !== 'object') return null;
  return addressKey({
    ...address,
    region: { code: address.region?.region_code ?? null },
    country: { code: address.country_code ?? null },
  });
}

// The customer's saved addresses from a GraphQL body, as `[{id, key}]` sorted by id, or null
// when the body has no full address list.
export function serverAddressBook(body) {
  const stack = [body?.data];
  while (stack.length) {
    const node = stack.pop();
    if (node && typeof node === 'object') {
      if (Array.isArray(node.addresses) && node.addresses.every((address) => address
        && 'id' in address && 'street' in address && 'firstname' in address)) {
        return node.addresses
          .map((address) => ({ id: String(address.id), key: savedAddressKey(address) }))
          .sort((a, b) => Number(a.id) - Number(b.id));
      }
      stack.push(...Object.values(node));
    }
  }
  return null;
}

// The address kind and `save_in_address_book` flag of an address mutation request body, or
// null when it sends no new address (for example a saved `customer_address_id`).
export function addressSaveFlag(requestBody) {
  let variables;
  try {
    variables = JSON.parse(requestBody)?.variables;
  } catch {
    return null;
  }
  const kinds = [['shipping', variables?.shippingAddress], ['billing', variables?.billingAddress]];
  const [kind, input] = kinds.find(([, value]) => value?.address
    && 'save_in_address_book' in value.address) || [];
  return kind ? { kind, save: input.address.save_in_address_book === true } : null;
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

const amountValue = (money) => (typeof money?.value === 'number' ? money.value : null);

// The comparable fields of a full cart address, or null for a partial one (the guest cart
// query returns only country, region and postcode).
function cartAddressFields(address) {
  if (!address || typeof address !== 'object' || !('firstname' in address)) return null;
  return {
    firstname: address.firstname,
    lastname: address.lastname,
    company: address.company,
    street: address.street,
    city: address.city,
    postcode: address.postcode,
    telephone: address.telephone,
    vat_id: address.vat_id,
    country: address.country?.code,
    regionCode: address.region?.code,
    regionLabel: address.region?.label,
  };
}

// A cart line as `{skus, quantity, rowTotals}`: the parent and variant SKUs, and every row
// total the UI may show (excluding or including tax, before or after item discounts).
// Null when the item carries no SKU, quantity or row total.
function serverItem(item) {
  const sku = item?.product?.sku;
  const rowTotal = amountValue(item?.prices?.row_total);
  if (typeof sku !== 'string' || typeof item.quantity !== 'number' || rowTotal === null) return null;
  const withTax = amountValue(item.prices.row_total_including_tax);
  const discount = amountValue(item.prices.total_item_discount) ?? 0;
  const totals = [rowTotal, withTax].filter((value) => value !== null);
  return {
    skus: [sku, item.configured_variant?.sku].filter(Boolean),
    quantity: item.quantity,
    rowTotals: [...totals, ...totals.map((value) => value - discount)],
  };
}

// Cart selections and total from a GraphQL body. Only fields present in the response are
// returned: `isVirtual` is a boolean, `shipping` is `{code, amount}` ("carrier - method",
// matching the radio value) or
// null, `payment` is a method code or null, `grandTotal` is a number or null, `subtotal` is
// the list of subtotals the UI may show, `items` is the list of cart lines (see
// `serverItem`), reported only when every line is complete, `email` is the cart email or
// null, and `shippingAddress`/`billingAddress` are full addresses (see `cartAddressFields`)
// or null when the cart has none.
export function serverCart(body) {
  const cart = {};
  const stack = [body?.data];
  while (stack.length) {
    const node = stack.pop();
    if (node && typeof node === 'object') {
      if (!('grandTotal' in cart) && node.prices && 'grand_total' in node.prices) {
        cart.grandTotal = node.prices.grand_total?.value ?? null;
      }
      if (!('subtotal' in cart) && node.prices && 'subtotal_excluding_tax' in node.prices) {
        cart.subtotal = ['subtotal_excluding_tax', 'subtotal_including_tax',
          'subtotal_with_discount_excluding_tax']
          .map((key) => amountValue(node.prices[key])).filter((value) => value !== null);
      }
      if (!('items' in cart) && Array.isArray(node.itemsV2?.items)) {
        const items = node.itemsV2.items.map(serverItem);
        if (items.every(Boolean)) cart.items = items;
      }
      // Customer objects also have an email; only a cart's is the order's.
      if (!('email' in cart) && 'email' in node
        && ('is_virtual' in node || 'billing_address' in node || 'shipping_addresses' in node)) {
        cart.email = node.email || null;
      }
      if (!('billingAddress' in cart) && 'billing_address' in node) {
        const address = cartAddressFields(node.billing_address);
        if (address || !node.billing_address) cart.billingAddress = address;
      }
      if (!('shippingAddress' in cart) && Array.isArray(node.shipping_addresses)) {
        const address = cartAddressFields(node.shipping_addresses[0]);
        if (address || !node.shipping_addresses.length) cart.shippingAddress = address;
      }
      if (!('isVirtual' in cart) && typeof node.is_virtual === 'boolean') {
        cart.isVirtual = node.is_virtual;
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

const sameAmount = (shown, candidates) => shown !== null
  && candidates.some((value) => typeof value === 'number' && Math.abs(shown - value) < 0.005);

// What the shopper sees that differs from the server cart, as field names. `shown` has
// `items` ([{sku, quantity, rowTotal}]), `subtotal`, `shipping` and `total` read from the
// page; `server` is a `serverCart` result. A shown amount of null is a mismatch unless the
// server does not report that value; shipping is not judged without a selected method.
export function renderedCartMismatches(shown, server) {
  const result = [];
  if (server.items) {
    const unmatched = [...shown.items];
    server.items.forEach((item) => {
      const index = unmatched.findIndex((line) => item.skus.includes(line.sku)
        && line.quantity === item.quantity && sameAmount(line.rowTotal, item.rowTotals));
      if (index === -1) result.push(`items.${item.skus.at(-1)}`);
      else unmatched.splice(index, 1);
    });
    unmatched.forEach((line) => result.push(`items.${line.sku}`));
  }
  if (server.subtotal?.length && !sameAmount(shown.subtotal, server.subtotal)) result.push('subtotal');
  const shipping = server.shipping?.amount;
  if (typeof shipping === 'number' && !sameAmount(shown.shipping, [shipping])) result.push('shipping');
  if (typeof server.grandTotal === 'number' && !sameAmount(shown.total, [server.grandTotal])) result.push('total');
  return result;
}

const formText = (value) => String(value ?? '').trim().replace(/\s+/g, ' ');
const streetLines = (street) => [street].flat().map(formText).filter(Boolean).join('\n');
const formFields = ['firstname', 'lastname', 'company', 'city', 'postcode', 'telephone', 'vat_id', 'country'];

// Form values the shopper sees that differ from the server cart, as field paths. `form` has
// `email` ({value, valid}), `shipping` and `billing` (the visible address forms' values,
// `regionIsCode` and `valid`, or null) and `billToShipping`; `server` is a `serverCart`
// result. Forms failing client validation are not judged (Place order validates them), nor
// is anything the server has not reported or has as null. A hidden billing form billed to
// shipping must match the shipping form. Whitespace runs and null/"" are equivalent.
export function renderedFormMismatches(form, server) {
  const result = [];
  if (form.email?.valid && typeof server.email === 'string'
    && formText(form.email.value) !== formText(server.email)) result.push('email');
  const judge = (kind, shown) => {
    const saved = server[`${kind}Address`];
    if (!shown?.valid || !saved) return;
    formFields.forEach((field) => {
      if (formText(shown[field]) !== formText(saved[field])) result.push(`${kind}.${field}`);
    });
    if (streetLines(shown.street) !== streetLines(saved.street)) result.push(`${kind}.street`);
    const region = shown.regionIsCode ? saved.regionCode : saved.regionLabel;
    if (formText(shown.region) !== formText(region)) result.push(`${kind}.region`);
  };
  judge('shipping', form.shipping);
  judge('billing', form.billing ?? (form.billToShipping === true ? form.shipping : null));
  return result;
}

// Emails `fuzzEmailThenPlaceOrder` types before clicking Place order (client-valid ones),
// and how long it waits in between, in milliseconds.
export const emailRaceValues = fieldValues('customer-email')
  .filter((value) => /^\s*[^@\s]+@[^@\s]+\.[^@\s]+\s*$/.test(value));
export const emailRaceDelays = [0, 500, 3000];

// Why an intercepted order request might not carry the email the shopper sees. `order` is
// recorded by the probe when the request is issued: `emailSaves` (guest email saves still
// awaiting a response), `field` (the visible email, or null), `cartEmailKnown` and
// `cartEmail` (the latest cart email reported by a response on this page that arrived
// before the request).
export function orderEmailProblems(order) {
  const problems = [];
  if (order.emailSaves > 0) problems.push('email save in flight');
  if (order.field !== null && order.cartEmailKnown
    && formText(order.field) !== formText(order.cartEmail)) problems.push('cart email differs');
  return problems;
}

// Only checkout saves can race the order. Ignore queries and unrelated mutations.
export function checkoutSaveOperation(text) {
  let decoded = text;
  try {
    decoded = decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    // Keep the original request when it is not URL encoded.
  }
  if (!/\bmutation\b/i.test(decoded)) return null;
  const compact = decoded.replace(/[_\s]/g, '').toLowerCase();
  return ['shippingaddress', 'billingaddress', 'shippingmethod', 'paymentmethod']
    .find((kind) => compact.includes(`set${kind}`)) || null;
}

export function orderCheckoutProblems(order) {
  const problems = (order.checkoutSaves || []).map((name) => `${name} save in flight`);
  const server = order.cart || {};
  const form = order.form || {};
  const withoutEmail = { ...form, email: null };
  problems.push(...renderedFormMismatches(withoutEmail, server));
  if (order.shippingMethod !== null && 'shipping' in server
    && order.shippingMethod !== (server.shipping?.code ?? null)) problems.push('shipping method differs');
  if (!order.combinedPayment && order.paymentMethod !== null && 'payment' in server
    && order.paymentMethod !== server.payment) problems.push('payment method differs');
  return problems;
}

// Whether GraphQL request text is a mutation that places an order (placeOrder,
// setPaymentMethodAndPlaceOrder, placeNegotiableQuoteOrder). Queries that merely mention
// one, such as reCAPTCHA's `recaptchaFormConfig(formType: PLACE_ORDER)`, are not.
export function isOrderMutation(text) {
  return /\bmutation\b/i.test(text) && /place_?(?:negotiable_?quote_?)?order/i.test(text);
}
