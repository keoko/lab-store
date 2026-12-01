import { loadDropin } from './dropin-realm.mjs';

// Loads the checkout drop-in into a fresh realm, so each test case starts with an empty
// mutation queue, event bus and checkout state.
export async function loadCheckout({ fetch, mutate }) {
  const { api } = loadDropin('storefront-checkout/api.js', { fetch, mutate });
  api.setEndpoint('https://commerce.test/graphql');
  api.s.cartId = 'cart-1';
  return {
    setShippingAddress: api.setShippingAddress,
    setBillingAddress: api.setBillingAddress,
    setBillToShipping: (value) => api.n({ isBillToShipping: value }),
    // How checkout forms turn a published cart address back into mutation input.
    addressInputFromModel: api.k,
    // The cart most recently published to checkout containers.
    publishedCart: () => api.a() ?? null,
  };
}

const REGIONS = { CA: { id: 12, label: 'California' }, TX: { id: 57, label: 'Texas' } };
const COUNTRIES = { US: 'United States', GB: 'United Kingdom', DE: 'Germany' };

export function validationError(address) {
  const missing = ['firstname', 'lastname', 'city', 'country_code']
    .find((field) => !String(address[field] ?? '').trim());
  if (missing) return `"${missing}" is required. Enter and try again.`;
  if (!String(address.street?.[0] ?? '').trim()) return '"street" is required. Enter and try again.';
  return null;
}

function cartAddress(address) {
  const region = REGIONS[address.region];
  return {
    city: address.city,
    company: address.company ?? null,
    country: {
      code: address.country_code,
      label: COUNTRIES[address.country_code] ?? address.country_code,
    },
    custom_attributes: [],
    fax: null,
    firstname: address.firstname,
    id: 1,
    lastname: address.lastname,
    middlename: null,
    postcode: address.postcode ?? null,
    prefix: null,
    region: region
      ? { code: address.region, label: region.label, region_id: region.id }
      : { code: null, label: null, region_id: 0 },
    street: address.street,
    suffix: null,
    telephone: address.telephone ?? null,
    uid: 'address-uid',
    vat_id: null,
  };
}

// An in-memory Commerce cart. Top-level mutation fields execute serially, and a field error
// does not roll back fields that already ran, as in GraphQL execution.
export function createBackend() {
  const backend = {
    cart: { shipping: null, billing: null },
    faults: [],
    requests: [],
  };

  const checkoutCart = () => ({
    id: 'cart-1',
    is_virtual: false,
    email: null,
    total_quantity: 1,
    has_available_free_gifts: false,
    billing_address: backend.cart.billing && cartAddress(backend.cart.billing),
    shipping_addresses: backend.cart.shipping ? [{
      ...cartAddress(backend.cart.shipping),
      available_shipping_methods: [],
      same_as_billing: false,
      selected_shipping_method: null,
    }] : [],
    available_payment_methods: [],
    selected_payment_method: null,
  });

  const resolvers = {
    setShippingAddressesOnCart: ({ shippingAddress }) => {
      const error = validationError(shippingAddress.address);
      if (error) return { error };
      backend.cart.shipping = structuredClone(shippingAddress.address);
      return { data: { cart: checkoutCart() } };
    },
    setBillingAddressOnCart: ({ billingAddress }) => {
      if (billingAddress.same_as_shipping) {
        if (!backend.cart.shipping) return { error: 'The shipping address is missing.' };
        backend.cart.billing = structuredClone(backend.cart.shipping);
        return { data: { cart: checkoutCart() } };
      }
      const error = validationError(billingAddress.address);
      if (error) return { error };
      backend.cart.billing = structuredClone(billingAddress.address);
      return { data: { cart: checkoutCart() } };
    },
  };

  const operationFields = {
    setShippingAddressOnCart: [['setShippingAddressesOnCart']],
    setShippingAddressOnCartAndUseAsBilling: [
      ['setShippingAddressesOnCart'],
      ['setBillingAddressOnCart', { billingAddress: { same_as_shipping: true } }],
    ],
    setBillingAddress: [['setBillingAddressOnCart']],
  };

  backend.fetch = async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    const operation = query.match(/mutation\s+(\w+)/)?.[1];
    const fields = operationFields[operation];
    if (!fields) throw new Error(`Unexpected GraphQL operation: ${operation}`);
    const fault = backend.faults.shift() ?? 'none';
    const request = { operation, fault, errors: [] };
    backend.requests.push(request);
    if (fault === 'network-before-commit') throw new TypeError('Failed to fetch');

    const data = {};
    fields.forEach(([field, literalArguments]) => {
      const result = resolvers[field](literalArguments ?? variables);
      data[field] = result.data ?? null;
      // Commerce reports input errors with an empty path.
      if (result.error) request.errors.push({ message: result.error, path: [] });
    });
    if (fault === 'network-after-commit') throw new TypeError('Failed to fetch');
    const body = request.errors.length ? { data, errors: request.errors } : { data };
    return new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
    });
  };
  return backend;
}

// Address identity as shoppers and orders see it.
export function addressFromInput(address) {
  if (!address) return null;
  return {
    firstName: address.firstname,
    lastName: address.lastname,
    street: address.street.filter(Boolean),
    city: address.city,
    postCode: address.postcode || undefined,
    countryCode: address.country_code,
    region: REGIONS[address.region] ? address.region : undefined,
    telephone: address.telephone || undefined,
  };
}

export function addressFromModel(address) {
  if (!address) return null;
  return {
    firstName: address.firstName,
    lastName: address.lastName,
    street: [...address.street],
    city: address.city,
    postCode: address.postCode,
    countryCode: address.country.code,
    region: address.region?.code,
    telephone: address.telephone,
  };
}
