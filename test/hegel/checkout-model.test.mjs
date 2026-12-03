// Checks the in-memory checkout backend against the ACCS sandbox: the countries fixture must
// match the store config, and the same random sequence of address mutations goes to both
// sides, whose errors and stored addresses must agree.
//   HEGEL_SANDBOX=1 node --test test/hegel/checkout-model.test.mjs
// Each test case uses a fresh guest cart with one item; no orders are placed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import {
  COUNTRIES, acceptedAddressInput, addressInput, createBackend, mutationAddress,
} from './checkout-harness.mjs';
import { createGuestCart, gql, sandboxEnabled } from './sandbox.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 15),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};

const ADDRESS = `firstname lastname street city company postcode telephone
  country { code label } region { code label region_id }`;
const CART = `shipping_addresses { ${ADDRESS} } billing_address { ${ADDRESS} }`;
// The operations the checkout drop-in sends, by the names the model backend expects.
const MUTATIONS = {
  shipping: `mutation setShippingAddressOnCart($cartId: String!, $shippingAddress: ShippingAddressInput!) {
    setShippingAddressesOnCart(input: { cart_id: $cartId, shipping_addresses: [$shippingAddress] }) { cart { ${CART} } }
  }`,
  shippingAsBilling: `mutation setShippingAddressOnCartAndUseAsBilling($cartId: String!, $shippingAddress: ShippingAddressInput!) {
    setShippingAddressesOnCart(input: { cart_id: $cartId, shipping_addresses: [$shippingAddress] }) { cart { ${CART} } }
    setBillingAddressOnCart(input: { cart_id: $cartId, billing_address: { same_as_shipping: true } }) { cart { ${CART} } }
  }`,
  billing: `mutation setBillingAddress($cartId: String!, $billingAddress: BillingAddressInput!) {
    setBillingAddressOnCart(input: { cart_id: $cartId, billing_address: $billingAddress }) { cart { ${CART} } }
  }`,
};

const pick = (address) => address && {
  ...Object.fromEntries(['firstname', 'lastname', 'street', 'city', 'company', 'postcode', 'telephone']
    .map((field) => [field, address[field]])),
  country: { code: address.country.code, label: address.country.label },
  region: { ...address.region },
};
const addressesOf = (cart) => cart && {
  shipping: pick(cart.shipping_addresses[0] ?? null),
  billing: pick(cart.billing_address),
};
const outcome = ({ data, errors }) => ({
  errors: (errors ?? []).map(({ message }) => message),
  responses: Object.fromEntries(Object.entries(data ?? {})
    .map(([field, value]) => [field, addressesOf(value?.cart ?? null)])),
});

async function newComparison() {
  const backend = createBackend();
  const cartId = await createGuestCart();
  await gql('mutation ($cartId: String!) { addProductsToCart(cartId: $cartId, cartItems: [{ sku: "ADB150", quantity: 1 }]) { cart { id } } }', { cartId });
  const model = {
    send: async (query, variables) => (await backend.fetch('https://commerce.test/graphql', {
      method: 'POST', body: JSON.stringify({ query, variables: { cartId: 'cart-1', ...variables } }),
    })).json(),
    stored: async () => addressesOf(backend.checkoutCart()),
  };
  const sandbox = {
    send: (query, variables) => gql(query, { cartId, ...variables }),
    stored: async () => addressesOf((await gql(`query ($cartId: String!) { cart(cart_id: $cartId) { ${CART} } }`, { cartId })).data.cart),
  };
  return async (label, query, variables) => {
    const expected = outcome(await sandbox.send(query, variables));
    const actual = outcome(await model.send(query, variables));
    assert.deepEqual(actual, expected, `${label} responds like Commerce`);
    assert.deepEqual(await model.stored(), await sandbox.stored(), `${label} stores what Commerce stores`);
  };
}

// Half the draws are accepted addresses, so sequences reach the in-place shipping update.
const address = gs.oneOf(acceptedAddressInput, addressInput)
  .map((input) => mutationAddress(input));

const rules = {
  shipping: async (tc, compare) => {
    const shippingAddress = { address: tc.draw(address, 'shipping') };
    const asBilling = tc.draw(gs.booleans(), 'asBilling');
    await compare(asBilling ? 'shipping as billing' : 'shipping', MUTATIONS[asBilling ? 'shippingAsBilling' : 'shipping'], { shippingAddress });
  },
  billing: async (tc, compare) => {
    const billingAddress = tc.draw(gs.booleans(), 'sameAsShipping')
      ? { same_as_shipping: true }
      : { address: tc.draw(address, 'billing') };
    await compare('billing', MUTATIONS.billing, { billingAddress });
  },
};

test('sandbox: the countries fixture matches the store config', { skip }, async () => {
  const { data } = await gql(`{
    countries { two_letter_abbreviation full_name_locale available_regions { id code name } }
    storeConfig { countries_with_required_region optional_zip_countries }
  }`);
  assert.deepEqual({
    requiredRegion: data.storeConfig.countries_with_required_region.split(',').sort(),
    optionalPostcode: data.storeConfig.optional_zip_countries.split(',').sort(),
    countries: data.countries.map((country) => ({
      code: country.two_letter_abbreviation,
      name: country.full_name_locale,
      regions: (country.available_regions ?? []).map(({ id, code, name }) => ({ id, code, name })),
    })).sort((a, b) => a.code.localeCompare(b.code)),
  }, COUNTRIES);
});

test('sandbox: the in-memory checkout backend validates and stores addresses like Commerce', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    await hegel.stateful.runAsync(tc, { rules }, await newComparison(), { stepCount: 4 });
  }, settings);
});
