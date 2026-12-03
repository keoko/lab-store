// Customer address books for signed-in tests: drawn entries, saved on the sandbox or numbered
// for the model, and the `customer_address_id` values a shopper may send.
import * as gs from '@hegeldev/hegel/generators';
import { acceptedAddressInput, mutationAddress, storedShippingAddress } from './checkout-harness.mjs';
import { createCustomer, gql } from './sandbox.mjs';

export const MISSING_ADDRESS_ID = 999999999;
const MODEL_OTHER_ADDRESS_ID = 1000;

// Up to two entries in cart address input form, maybe one the default billing address, and
// each maybe the default shipping address (which Commerce never copies into a cart).
export const addressBook = gs.composite((tc) => {
  const addresses = tc.draw(gs.arrays(acceptedAddressInput, { maxSize: 2 }), 'address book')
    .map(mutationAddress);
  const defaultBilling = tc.draw(gs.integers({ minValue: -1, maxValue: addresses.length - 1 }), 'default billing');
  return addresses.map((address, index) => ({
    address,
    defaultBilling: index === defaultBilling,
    defaultShipping: tc.draw(gs.booleans(), `default shipping ${index}`),
  }));
});

// The model's book: entries numbered from 1, and one other customer's entry.
export const modelAddressBook = (entries) => ({
  book: entries.map((entry, index) => ({ ...entry, id: index + 1 })),
  otherAddressId: MODEL_OTHER_ADDRESS_ID,
});

// Saves an entry as the account drop-in does, with the region resolved as for a cart address.
async function saveAddress(token, { address, defaultBilling = false, defaultShipping = false }) {
  // Unlike cart addresses, the book types the country as an enum, so it must be upper case.
  const { region, country_code: countryCode } = storedShippingAddress(address);
  const { data, errors } = await gql(`mutation ($input: CustomerAddressInput!) {
    createCustomerAddress(input: $input) { id } }`, {
    input: {
      ...address,
      country_code: countryCode,
      // The book takes a region id only for a known region; free text is saved without one.
      region: {
        region_code: region.code,
        region: region.label,
        region_id: region.code ? region.region_id : undefined,
      },
      region_id: undefined,
      default_billing: defaultBilling,
      default_shipping: defaultShipping,
    },
  }, { token });
  if (errors) throw new Error(`createCustomerAddress: ${errors.map(({ message }) => message).join('; ')}`);
  return data.createCustomerAddress.id;
}

// Throwaway customers, deleted by `removeCustomers` when a test file ends.
const customers = [];
export const removeCustomers = () => Promise.all(customers.splice(0)
  .map((customer) => customer.remove()));
export async function throwawayCustomer() {
  const customer = await createCustomer();
  customers.push(customer);
  return customer;
}

// One other customer's entry, shared by every case.
let other;
export const otherAddressId = () => {
  other ??= throwawayCustomer().then(({ token }) => saveAddress(token, {
    address: mutationAddress({
      firstName: 'Ada', lastName: 'Lee', street: ['1 Main St'], city: 'Austin', countryCode: 'US', region: 'TX', postcode: '78701', telephone: '555-0100',
    }),
  }));
  return other;
};

// A fresh sandbox customer with `entries` saved, one at a time so ids follow their order,
// before the customer cart exists.
export async function sandboxCustomer(entries) {
  const customer = await throwawayCustomer();
  const book = await entries.reduce(async (saved, entry) => [
    ...await saved, { ...entry, id: await saveAddress(customer.token, entry) },
  ], Promise.resolve([]));
  return { ...customer, book, otherAddressId: await otherAddressId() };
}

// A `customer_address_id`: usually one of the customer's own entries, else another
// customer's or one that doesn't exist.
export const addressIdFor = ({ book = [], otherAddressId: otherId }) => {
  const own = book.map(({ id }) => id);
  return gs.sampledFrom([...own, ...own, otherId, MISSING_ADDRESS_ID]);
};
