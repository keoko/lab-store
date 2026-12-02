export function addressCountryRules({
  availableCountries, countriesWithRequiredRegion, optionalZipCountries,
}) {
  if (!Array.isArray(availableCountries) || !Array.isArray(countriesWithRequiredRegion)
    || !Array.isArray(optionalZipCountries)) return null;
  return Object.fromEntries(availableCountries.map((country) => [country.value, {
    regionRequired: countriesWithRequiredRegion.includes(country.value),
    postcodeRequired: !optionalZipCountries.includes(country.value),
    regions: (country.availableRegions || []).map((region) => `${region.code},${region.id}`),
  }]));
}

export function countryRulesFromResponse(body) {
  const { countries, storeConfig } = body?.data || {};
  if (!Array.isArray(countries) || typeof storeConfig?.countries_with_required_region !== 'string'
    || typeof storeConfig?.optional_zip_countries !== 'string' || body.errors?.length) return null;
  const list = (value) => value.split(',').map((code) => code.trim()).filter(Boolean);
  return addressCountryRules({
    availableCountries: countries.map((country) => ({
      value: country.two_letter_abbreviation,
      availableRegions: country.available_regions,
    })),
    countriesWithRequiredRegion: list(storeConfig.countries_with_required_region),
    optionalZipCountries: list(storeConfig.optional_zip_countries),
  });
}

export function captureAddressControls(document) {
  const visible = (element) => Boolean(element && !element.closest('[hidden], [inert]')
    && element.getBoundingClientRect().height > 0);
  const required = (element) => Boolean(element?.required
    || element?.getAttribute('aria-required') === 'true');
  return ['shipping', 'billing'].flatMap((kind) => {
    const country = document.getElementById(`${kind}_country_code`);
    if (!visible(country) || country.disabled
      || !visible(document.getElementById(`${kind}_firstname`))) return [];
    const region = document.getElementById(`${kind}_region`);
    const postcode = document.getElementById(`${kind}_postcode`);
    return [{
      kind,
      country: country.value,
      countries: [...(country.options || [])]
        .filter((option) => option.value && !option.disabled).map((option) => option.value),
      regionType: visible(region) ? region.tagName : null,
      regionRequired: required(region),
      regions: [...(region?.options || [])].map((option) => option.value).filter(Boolean),
      selectedRegion: region?.value ?? '',
      postcodeVisible: visible(postcode),
      postcodeRequired: required(postcode),
    }];
  });
}

export function addressControlProblems(form, rules) {
  const expected = rules?.[form.country];
  if (!expected) return [];
  const problems = [];
  const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (form.regionType !== (expected.regions.length ? 'SELECT' : 'INPUT')) {
    problems.push('region control differs');
  }
  if (!same(form.regions, expected.regions)) problems.push('region options differ');
  if (expected.regions.length && form.selectedRegion
    && !expected.regions.includes(form.selectedRegion)) problems.push('selected region belongs to another country');
  if (form.regionRequired !== expected.regionRequired) problems.push('region requiredness differs');
  if (!form.postcodeVisible || form.postcodeRequired !== expected.postcodeRequired) {
    problems.push('postcode requiredness differs');
  }
  return problems;
}
