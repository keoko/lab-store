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

export const defaultCheckoutSku = 'ADB150';

// Mode chosen by run.mjs through the start URL and kept for the browser session.
export function checkoutMode(window) {
  const stored = window.sessionStorage.getItem('bombadil-mode');
  if (stored) return JSON.parse(stored);
  const params = new URLSearchParams(window.location.search);
  const sku = params.get('bombadil-sku') || defaultCheckoutSku;
  return {
    customer: params.get('bombadil-customer') === 'new' ? 'new' : 'guest',
    sku: /^[\w-]{1,64}$/.test(sku) ? sku : defaultCheckoutSku,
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

export function canSubmitTestOrder(state, cart) {
  return state.path === '/checkout' && !state.attempted
    && state.prepared && state.preparedAge >= 12000
    && state.termsAccepted && state.offlinePayment && state.shippingSelected
    && cart?.isGuest === true && cart.isEmpty === false
    && cart.email === testGuest.email
    && cart.selectedPaymentMethod?.code === 'checkmo'
    && isTestAddress(cart.billingAddress)
    && cart.shippingAddresses?.length === 1
    && isTestAddress(cart.shippingAddresses[0])
    && cart.shippingAddresses[0].selectedShippingMethod?.code === 'flatrate';
}
