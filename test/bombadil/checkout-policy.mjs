export const testGuest = {
  email: 'bombadil-checkout@example.invalid',
  firstName: 'Bombadil',
  lastName: 'Test',
  city: 'Austin',
  postCode: '78758',
  telephone: '2025550100',
};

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
