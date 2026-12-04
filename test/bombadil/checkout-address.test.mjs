import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressControlProblems, countryRulesFromResponse } from './checkout-address-policy.mjs';

const response = {
  data: {
    countries: [
      { two_letter_abbreviation: 'US', available_regions: [{ code: 'TX', id: 57 }] },
      { two_letter_abbreviation: 'HK', available_regions: null },
    ],
    storeConfig: { countries_with_required_region: ' US ', optional_zip_countries: 'HK' },
  },
};
const rules = countryRulesFromResponse(response);
const form = {
  country: 'US',
  regionType: 'SELECT',
  regionRequired: true,
  regions: ['TX,57'],
  selectedRegion: 'TX,57',
  postcodeVisible: true,
  postcodeRequired: true,
};

test('country rules come from complete configured metadata, not hardcoded country assumptions', () => {
  assert.deepEqual(addressControlProblems(form, rules), []);
  const changed = countryRulesFromResponse({
    data: {
      ...response.data,
      storeConfig: {
        countries_with_required_region: '', optional_zip_countries: 'US',
      },
    },
  });
  assert.deepEqual(addressControlProblems(form, changed), [
    'region requiredness differs', 'postcode requiredness differs',
  ]);
  assert.equal(countryRulesFromResponse({ data: { countries: response.data.countries } }), null);
  assert.equal(countryRulesFromResponse({ ...response, errors: [{ message: 'Unavailable' }] }), null);
  assert.deepEqual(addressControlProblems(form, null), []);
  assert.deepEqual(addressControlProblems({ ...form, country: 'unknown' }, rules), []);
});

test('switching to a country without regions or required postcodes detects stale controls', () => {
  assert.deepEqual(addressControlProblems({ ...form, country: 'HK' }, rules), [
    'region control differs', 'region options differ', 'region requiredness differs',
    'postcode requiredness differs',
  ]);
  assert.deepEqual(addressControlProblems({
    ...form,
    country: 'HK',
    regionType: 'INPUT',
    regionRequired: false,
    regions: [],
    selectedRegion: 'Hong Kong',
    postcodeRequired: false,
  }, rules), []);
});

test('missing postcode and a foreign selected region fail even when required flags match', () => {
  assert.deepEqual(addressControlProblems({
    ...form, postcodeVisible: false, selectedRegion: 'ON,74',
  }, rules), ['selected region belongs to another country', 'postcode requiredness differs']);
});
