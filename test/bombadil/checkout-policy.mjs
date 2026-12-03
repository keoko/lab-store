export const testGuest = {
  email: 'bombadil-checkout@example.invalid',
  firstName: 'Bombadil',
  lastName: 'Test',
  city: 'Austin',
  postCode: '78758',
  telephone: '2025550100',
};

// Saved addresses for throwaway customers; Bombadil chooses how many each run creates.
export const testSavedAddresses = ['Austin', 'Dallas'].map((city, index) => ({
  firstname: 'Saved',
  lastname: city,
  street: [`${index + 1} Saved Street`],
  city,
  postcode: testGuest.postCode,
  region: { region_code: 'TX', region_id: 57 },
  country_code: 'US',
  telephone: testGuest.telephone,
  default_shipping: index === 0,
  default_billing: index === 0,
}));

// New shipping address a signed-in customer types before signing out. The values are
// distinctive so any copy left behind after sign-out can be found.
export const privateAddress = {
  firstname: 'Privatefirst',
  lastname: 'Privatelast',
  street: '7 Private Signout Road',
  city: 'Privateville',
  postcode: '77001',
  telephone: '7135550199',
};

// Where each customer value still appears; `places` maps a location (storage key, cookie,
// field, page text) to its text. Matching ignores case and also finds URL-encoded copies.
export function customerDataLeaks(values, places) {
  const needles = values.filter((value) => typeof value === 'string' && value.length >= 4)
    .map((value) => [value, [value, encodeURIComponent(value)].map((text) => text.toLowerCase())]);
  return Object.entries(places).flatMap(([where, text]) => {
    const haystack = String(text ?? '').toLowerCase();
    return needles.filter(([, forms]) => forms.some((form) => haystack.includes(form)))
      .map(([value]) => ({ where, value }));
  });
}

export const defaultCheckoutSku = 'ADB150';

// Mode chosen by run.mjs through the start URL and kept for the browser session.
export function checkoutMode(window) {
  const stored = window.sessionStorage.getItem('bombadil-mode');
  if (stored) return JSON.parse(stored);
  const params = new URLSearchParams(window.location.search);
  const sku = params.get('bombadil-sku') || defaultCheckoutSku;
  const customer = params.get('bombadil-customer');
  return {
    customer: ['new', 'signout', 'signin'].includes(customer) ? customer : 'guest',
    sku: /^[\w-]{1,64}$/.test(sku) ? sku : defaultCheckoutSku,
    paymentTransitions: params.get('bombadil-payment-transitions') === '1',
    couponCode: /^[\w-]{1,50}$/.test(params.get('bombadil-coupon-code') || '')
      ? params.get('bombadil-coupon-code') : '',
  };
}

export function isTestAddress(address) {
  return address?.firstName === testGuest.firstName
    && address.lastName === testGuest.lastName
    && address.country?.code === 'US'
    && address.city === testGuest.city
    && address.postCode === testGuest.postCode
    && address.telephone === testGuest.telephone
    && ['100 Test Street', '101 Test Street'].includes(address.street?.[0]);
}

// Names of the guard checks that fail; an empty list means the order may be submitted.
export function testOrderGuardProblems(state, cart) {
  const checks = {
    path: state.path === '/checkout',
    notAttempted: !state.attempted,
    prepared: Boolean(state.prepared) && state.preparedAge >= 12000,
    termsAccepted: Boolean(state.termsAccepted),
    offlinePayment: Boolean(state.offlinePayment),
    shippingSelected: Boolean(state.shippingSelected),
    guestCart: cart?.isGuest === true,
    nonEmptyCart: cart?.isEmpty === false,
    email: cart?.email === testGuest.email,
    paymentMethod: cart?.selectedPaymentMethod?.code === 'checkmo',
    billingAddress: isTestAddress(cart?.billingAddress),
    singleShippingAddress: cart?.shippingAddresses?.length === 1,
    shippingAddress: isTestAddress(cart?.shippingAddresses?.[0]),
    shippingMethod: cart?.shippingAddresses?.[0]?.selectedShippingMethod?.code === 'flatrate',
  };
  return Object.keys(checks).filter((name) => !checks[name]);
}

export function canSubmitTestOrder(state, cart) {
  return testOrderGuardProblems(state, cart).length === 0;
}
