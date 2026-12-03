import { readFileSync } from 'node:fs';
import * as gs from '@hegeldev/hegel/generators';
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

// Countries, regions and address rules as the ACCS sandbox's store config reports them
// (`countries` and `storeConfig`). checkout-model.test.mjs checks the fixture and the rules
// below against the sandbox.
const fixture = new URL('./fixtures/sandbox-countries.json', import.meta.url);
export const COUNTRIES = JSON.parse(readFileSync(fixture, 'utf8'));
const countryOf = (code) => COUNTRIES.countries
  .find((country) => country.code === String(code ?? '').toUpperCase());
const REGION_REQUIRED = new Set(COUNTRIES.requiredRegion);
const POSTCODE_OPTIONAL = new Set(COUNTRIES.optionalPostcode);

// Commerce counts a field as missing if it has only ASCII whitespace.
const blank = (value) => /^[ \t\n\r\v\f]*$/.test(value ?? '');
// PHP's trim, which also strips NUL.
const phpTrim = (value) => value.replace(/^[ \t\n\r\0\v]+|[ \t\n\r\0\v]+$/g, '');
// Commerce stores the street as its lines joined by newlines and trimmed.
const streetLines = (lines) => phpTrim(lines.join('\n')).split('\n');
// Commerce requires the first stored line, blank by the wider whitespace set (form feeds too).
const blankStreet = (lines) => blank(streetLines(lines)[0]);
export const STREET_LINES = 2;
const regionJson = ({ id, code, name }) => ({ code, label: name, region_id: id });

// PHP's is_numeric.
const NUMERIC = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/;
const INT_MAX = 2 ** 31 - 1;

// Without a region ID, Commerce reads numeric region text as one. Countries that require a
// region accept only an ID written exactly. The others store the number cast to an integer, and
// one that isn't a 32-bit integer fails GraphQL output after the address is saved.
function numericRegion(country, text, required) {
  const value = Number(text);
  const region = country.regions.find(({ id }) => id === value);
  if (required) {
    if (!region) return { missing: '"regionId" is required. Enter and try again.' };
    if (text !== String(value)) {
      return { missing: `Invalid value of "${text}" provided for the regionId field.` };
    }
    return { region: regionJson(region) };
  }
  const exact = Number.isInteger(value) && Math.abs(value) <= INT_MAX;
  const cast = Math.trunc(value);
  const id = exact ? value + 0 : (cast && Math.abs(cast) <= INT_MAX && cast) || null;
  const stored = country.regions.find((candidate) => candidate.id === id);
  return {
    region: stored ? regionJson(stored) : { code: null, label: text, region_id: id },
    ...(!exact && { serverError: true }),
  };
}

// The region Commerce stores, or its error. A region ID must belong to the country; without
// one, a region code of the country (any case) selects it, then numeric text (see above).
// Countries that require a region accept nothing else; the others store other text as is.
function resolveRegion(
  country,
  { region: text, region_id: id },
  required = REGION_REQUIRED.has(country.code),
) {
  if (id) {
    const region = country.regions.find((candidate) => candidate.id === id);
    const mismatch = 'The region_id does not match the selected country or region';
    const notPart = 'The specified region is not a part of the selected country or region';
    if (!region) return { error: required ? mismatch : notPart };
    const otherCode = text && text.toUpperCase() !== region.code.toUpperCase();
    if (required && otherCode) return { error: mismatch };
    return { region: regionJson(region) };
  }
  const byCode = text ? country.regions
    .filter(({ code }) => code.toUpperCase() === text.toUpperCase()) : [];
  if (byCode.length > 1) return { error: 'Region input is ambiguous. Specify region_id.' };
  if (byCode.length) return { region: regionJson(byCode[0]) };
  // PHP treats "0" as empty.
  if (text === '0') {
    return required ? { error: 'Region is required.' }
      : { region: { code: null, label: text, region_id: null } };
  }
  if (text && NUMERIC.test(text)) return numericRegion(country, text, required);
  // Unresolved text is reported with the missing required fields; the other errors stop checks.
  if (required && text) return { missing: '"regionId" is required. Enter and try again.' };
  if (required) return { error: 'Region is required.' };
  if (text === undefined && id === undefined) return { omitted: true };
  return { region: { code: text ?? null, label: text ?? null, region_id: id ?? null } };
}

// A name is invalid only if its first run of allowed characters isn't the whole name, so a
// name of disallowed characters alone passes. City and phone allow only their characters.
// Commerce's \s is PCRE's: Unicode separators plus ASCII whitespace, NEL and U+180E.
// Commerce's PCRE knows Unicode 15.0, so letters, marks, digits and separators assigned since
// (NEWER, from DerivedAge.txt 17.0) are not allowed there.
const NEWER = [
  '\\u{88F}\\u{897}\\u{C5C}\\u{CDC}\\u{1ACF}-\\u{1ADD}\\u{1AE0}-\\u{1AEB}',
  '\\u{1C89}-\\u{1C8A}\\u{A7CB}-\\u{A7CF}\\u{A7D2}\\u{A7D4}\\u{A7DA}-\\u{A7DC}\\u{A7F1}',
  '\\u{105C0}-\\u{105F3}\\u{10940}-\\u{10959}\\u{10D40}-\\u{10D65}\\u{10D69}-\\u{10D6D}',
  '\\u{10D6F}-\\u{10D85}\\u{10EC2}-\\u{10EC7}\\u{10EFA}-\\u{10EFC}\\u{11380}-\\u{11389}',
  '\\u{1138B}\\u{1138E}\\u{11390}-\\u{113B5}\\u{113B7}-\\u{113C0}\\u{113C2}\\u{113C5}',
  '\\u{113C7}-\\u{113CA}\\u{113CC}-\\u{113D3}\\u{113E1}-\\u{113E2}\\u{116D0}-\\u{116E3}',
  '\\u{11B60}-\\u{11B67}\\u{11BC0}-\\u{11BE0}\\u{11BF0}-\\u{11BF9}\\u{11DB0}-\\u{11DDB}',
  '\\u{11DE0}-\\u{11DE9}\\u{11F5A}\\u{13460}-\\u{143FA}\\u{16100}-\\u{16139}',
  '\\u{16D40}-\\u{16D6C}\\u{16D70}-\\u{16D79}\\u{16EA0}-\\u{16EB8}\\u{16EBB}-\\u{16ED3}',
  '\\u{16FF2}-\\u{16FF3}\\u{187F8}-\\u{187FF}\\u{18CFF}\\u{18D09}-\\u{18D1E}',
  '\\u{18D80}-\\u{18DF2}\\u{1CCF0}-\\u{1CCF9}\\u{1E5D0}-\\u{1E5FA}\\u{1E6C0}-\\u{1E6DE}',
  '\\u{1E6E0}-\\u{1E6F5}\\u{1E6FE}-\\u{1E6FF}\\u{2B73A}-\\u{2B73F}\\u{2CEA2}-\\u{2CEAD}',
  '\\u{2EBF0}-\\u{2EE5D}\\u{323B0}-\\u{33479}',
].join('');
const S = '\\p{Z}\\t\\n\\v\\f\\r\\x85\\u180e';
const known = (chars) => `(?:(?![${NEWER}])[${chars}])`;
const NAME_RUN = new RegExp(`${known(`\\p{L}\\p{M},\\-_.'’\`&${S}\\p{Nd}`)}{1,255}`, 'u');
const CITY = new RegExp(`^${known(`\\p{L}\\p{M}${S}\\p{Nd}\\-_'’.,&()`)}+$`, 'u');
const PHONE = new RegExp(`^${known(`\\p{Nd}${S}+\\-()./`)}+$`, 'u');
const validName = (value) => {
  const run = value.match(NAME_RUN);
  return !run || run[0] === value;
};
const FORMATS = [
  // Commerce counts lines again as it would store them, so a line with newlines can exceed it.
  ['street', (lines) => streetLines(lines).length <= STREET_LINES, `"Street Address" cannot contain more than ${STREET_LINES} lines.`],
  ['firstname', validName, 'First Name is not valid!'],
  ['lastname', validName, 'Last Name is not valid!'],
  ['city', (value) => CITY.test(value), "Invalid City. Please use letters, numbers, spaces,\n                and the following characters: - _ ' ’ . , & ( )"],
  ['telephone', (value) => PHONE.test(value), 'Invalid Phone Number. Please use 0-9, +, -, (, ), ., / and space.'],
];

// Commerce checks the country, the region and the street line count, then reports every
// missing required field, then every badly formatted one in a single message.
export function addressErrors(address, kind = 'shipping') {
  const country = countryOf(address.country_code);
  if (!country) return ['Country is not available'];
  const { error, missing: regionMissing } = resolveRegion(country, address);
  if (error) return [error];
  if (address.street.length > STREET_LINES) {
    return [`"Street Address" cannot contain more than ${STREET_LINES} lines.`];
  }
  const required = ['firstname', 'lastname', 'street', 'city', 'telephone', 'postcode']
    .filter((field) => field !== 'postcode' || !POSTCODE_OPTIONAL.has(country.code));
  const missing = required
    .filter((field) => (field === 'street' ? blankStreet(address.street) : blank(address[field])))
    .map((field) => `"${field}" is required. Enter and try again.`)
    .concat(regionMissing ?? []);
  if (missing.length) return missing;
  const invalid = FORMATS.filter(([field, valid]) => !valid(address[field]))
    .map(([, , message]) => message);
  return invalid.length ? [`The ${kind} address contains invalid data: ${invalid.join(', ')}`] : [];
}

const ALL_REGIONS = COUNTRIES.countries.flatMap(({ regions }) => regions);
const text = (examples) => gs.oneOf(gs.sampledFrom(examples), gs.text({ maxSize: 6 }));
const optional = (generator) => gs.oneOf(gs.just(undefined), generator);

const filled = (examples) => text(examples).filter((value) => !blank(value));
const formatted = (field) => FORMATS.find(([name]) => name === field)[1];
const acceptedText = (field, examples) => filled(examples).filter(formatted(field));
const PHONE_CHARS = [...'0123456789+-()./ ', '٣'];
const phone = gs.oneOf(
  gs.sampledFrom(['555-0100', '+1 (555) 01.0/2']),
  gs.arrays(gs.sampledFrom(PHONE_CHARS), { minSize: 1, maxSize: 8 }).map((chars) => chars.join('')),
).filter((value) => !blank(value));
const NAMES = ['Ada', 'Grace', 'Zoë'];
const STREETS = ['1 Main St', 'Apt 2'];

// A region for `setShippingAddress`/`setBillingAddress` input: none, one of the country's
// regions (by code, ID or both, or by name), another country's region, or any text.
const regionFor = (country, kinds) => gs.composite((tc) => {
  const own = country?.regions.length ? ['code', 'id', 'both', 'name'] : [];
  const kind = tc.draw(gs.sampledFrom(kinds([...own, 'none', 'other', 'text'])), 'region kind');
  if (kind === 'none') return {};
  if (kind === 'text') return { region: tc.draw(text(['', 'Kent', 'Texas', 'tx', 'bay']), 'region') };
  const region = tc.draw(gs.sampledFrom(kind === 'other' ? ALL_REGIONS : country.regions), 'region');
  return {
    code: { region: region.code },
    id: { regionId: region.id },
    both: { region: region.code, regionId: region.id },
    name: { region: region.name },
    other: { regionId: region.id },
  }[kind];
});

const COUNTRY_CODES = COUNTRIES.countries.map(({ code }) => code);
const countryCode = (unknown) => gs.oneOf(
  gs.sampledFrom(['US', 'GB', 'DE', 'CA', 'FR']),
  gs.sampledFrom(COUNTRY_CODES),
  gs.sampledFrom(['us', ...unknown]),
);

// Checkout address input as the drop-in takes it. Most draws pick a few common countries;
// the rest cover every sandbox country and unknown codes. Fields left undefined are omitted
// from the mutation.
export const addressInput = gs.composite((tc) => {
  const code = tc.draw(countryCode(['XX']), 'country');
  return {
    firstName: tc.draw(text(NAMES), 'firstName'),
    lastName: tc.draw(text(NAMES), 'lastName'),
    street: tc.draw(gs.arrays(gs.oneOf(text(STREETS), gs.just('')), { minSize: 1, maxSize: STREET_LINES + 1 }), 'street'),
    city: tc.draw(text(['Austin', 'Berlin']), 'city'),
    countryCode: code,
    ...tc.draw(regionFor(countryOf(code), (kinds) => kinds), 'region'),
    postcode: tc.draw(optional(text(['78701', '', '10115'])), 'postcode'),
    telephone: tc.draw(optional(gs.oneOf(text(['555-0100', '']), phone)), 'telephone'),
  };
});

// The mutation input the drop-in sends for `addressInput`.
export const mutationAddress = (input) => JSON.parse(JSON.stringify({
  firstname: input.firstName,
  lastname: input.lastName,
  street: input.street,
  city: input.city,
  country_code: input.countryCode,
  region: input.region,
  region_id: input.regionId,
  postcode: input.postcode,
  telephone: input.telephone,
}));

// Input Commerce accepts, drawn directly: filtering `addressInput` rejects most draws.
// `countries` draws the country code.
export const acceptedAddressIn = (countries) => gs.composite((tc) => {
  const code = tc.draw(countries, 'country');
  const country = countryOf(code);
  const regionKinds = REGION_REQUIRED.has(country.code)
    ? (kinds) => kinds.filter((kind) => ['code', 'id', 'both'].includes(kind))
    : (kinds) => kinds.filter((kind) => kind !== 'other');
  const postcode = POSTCODE_OPTIONAL.has(country.code)
    ? optional(text(['', '10115'])) : filled(['78701', '10115']);
  return {
    firstName: tc.draw(acceptedText('firstname', NAMES), 'firstName'),
    lastName: tc.draw(acceptedText('lastname', NAMES), 'lastName'),
    street: tc.draw(gs.arrays(gs.oneOf(text(STREETS), gs.just('')), {
      minSize: 1, maxSize: STREET_LINES,
    }).filter((lines) => !blankStreet(lines) && formatted('street')(lines)), 'street'),
    city: tc.draw(acceptedText('city', ['Austin', 'Berlin']), 'city'),
    countryCode: code,
    ...tc.draw(regionFor(country, regionKinds), 'region'),
    postcode: tc.draw(postcode, 'postcode'),
    telephone: tc.draw(phone, 'telephone'),
  };
  // A few rare cases, such as region codes shared by several regions, are left to the model.
}).filter((input) => !addressErrors(mutationAddress(input)).length && !savesWithError(input));
export const acceptedAddressInput = acceptedAddressIn(countryCode([]));

// Valid input whose numeric region text fails with a server error after Commerce saves it.
export function savesWithError(input) {
  const address = mutationAddress(input);
  const country = countryOf(address.country_code);
  return Boolean(country && !addressErrors(address).length
    && resolveRegion(country, address).serverError);
}

const FIELDS = ['firstname', 'lastname', 'street', 'city', 'company', 'postcode', 'telephone'];

// The address Commerce stores for valid input. A shipping address is updated in place: fields
// the input omits keep their previous values.
// Empty strings are stored as null, though the saving mutation's response shows them as sent.
const stored = (value) => (value === '' ? null : value);

// The region Commerce saves for valid input. An omitted region is resolved again from the
// previous label, as if sent as text, without the required-region check.
function savedRegion(address, previous) {
  const country = countryOf(address.country_code);
  const resolved = resolveRegion(country, address);
  if (!resolved.omitted) return resolved;
  const kept = previous?.region.label;
  if (kept == null) return { region: { code: null, label: null, region_id: null } };
  return resolveRegion(country, { region: kept }, false);
}

function storedAddress(address, previous, { region }) {
  const country = countryOf(address.country_code);
  return {
    ...Object.fromEntries(FIELDS.map((field) => [field, previous?.[field] ?? null])),
    ...Object.fromEntries(FIELDS.filter((field) => address[field] !== undefined)
      .map((field) => [field, stored(address[field])])),
    ...(address.street && { street: streetLines(address.street) }),
    country_code: country.code,
    region: { ...region, code: stored(region.code), label: stored(region.label) },
  };
}

// The response of the mutation that saved typed `address` shows the fields sent empty as
// empty, though Commerce stores them as null.
export function echoEmptyFields(saved, address) {
  FIELDS.filter((field) => address[field] === '').forEach((field) => { saved[field] = ''; });
  const { region } = savedRegion(address);
  if (region?.code === '') saved.region = region;
}

// The cart as the mutation that saved `address` returns it.
function savedResponse(backend, address, key, { serverError }) {
  const cart = backend.checkoutCart();
  if (serverError) return { errors: ['Internal server error'] };
  echoEmptyFields(key === 'shipping' ? cart.shipping_addresses[0] : cart.billing_address, address);
  return { data: { cart } };
}

// The shipping address Commerce stores for valid input, and the billing address it copies from
// it for `same_as_shipping`. Copying the shipping address trims its phone number.
export const storedShippingAddress = (address, previous) => storedAddress(
  address,
  previous,
  savedRegion(address, previous),
);
export const billingFromShipping = (shipping) => ({
  ...structuredClone(shipping),
  telephone: shipping.telephone && phpTrim(shipping.telephone),
});

export function cartAddress(address) {
  return {
    city: address.city,
    company: address.company,
    // Commerce labels cart address countries with their code.
    country: { code: address.country_code, label: address.country_code },
    custom_attributes: [],
    fax: null,
    firstname: address.firstname,
    // The address book entry it was copied from, if any.
    id: address.customerAddressId ?? null,
    lastname: address.lastname,
    middlename: null,
    postcode: address.postcode,
    prefix: null,
    region: address.region,
    street: address.street,
    suffix: null,
    telephone: address.telephone,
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

  backend.checkoutCart = () => ({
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
    setShippingAddressesOnCart: ({ shippingAddress: { address } }) => {
      const errors = addressErrors(address);
      if (errors.length) return { errors };
      const region = savedRegion(address, backend.cart.shipping);
      backend.cart.shipping = storedAddress(address, backend.cart.shipping, region);
      return savedResponse(backend, address, 'shipping', region);
    },
    setBillingAddressOnCart: ({ billingAddress }) => {
      if (billingAddress.same_as_shipping) {
        if (!backend.cart.shipping) return { errors: ['Could not use the "same_as_shipping" option, because the shipping address has not been set.'] };
        backend.cart.billing = billingFromShipping(backend.cart.shipping);
        return { data: { cart: backend.checkoutCart() } };
      }
      const errors = addressErrors(billingAddress.address, 'billing');
      if (errors.length) return { errors };
      const region = savedRegion(billingAddress.address);
      backend.cart.billing = storedAddress(billingAddress.address, null, region);
      return savedResponse(backend, billingAddress.address, 'billing', region);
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
      // Commerce reports input errors with an empty path, and only those of the first field
      // that fails; later fields still run.
      if (request.errors.length === 0) {
        (result.errors ?? []).forEach((message) => request.errors.push({ message, path: [] }));
      }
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
export function addressFromBackend(address) {
  if (!address) return null;
  return {
    firstName: address.firstname,
    lastName: address.lastname,
    street: address.street.filter(Boolean),
    city: address.city,
    postCode: address.postcode || undefined,
    countryCode: address.country_code,
    region: address.region.code || undefined,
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
    region: address.region?.code || undefined,
    telephone: address.telephone,
  };
}
