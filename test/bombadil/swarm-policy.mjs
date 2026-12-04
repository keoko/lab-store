export const swarmProfiles = {
  fields: ['field', 'hold', 'region', 'restore'],
  'country-methods': ['country', 'method', 'addressMethod', 'region', 'restore'],
  navigation: ['toggle', 'navigate', 'restore'],
};

export function swarmAllows(profile, group) {
  return profile === 'mixed' || Boolean(swarmProfiles[profile]?.includes(group));
}

export function missingSwarmProfiles(profiles, selection) {
  const expected = selection === 'random' ? Object.keys(swarmProfiles) : [selection];
  return expected.filter((profile) => !profiles[profile]?.changedRuns);
}

export function observedCheckoutValues(state) {
  if (!state || state.path !== '/checkout') return null;
  return JSON.stringify({
    fields: state.fieldValues,
    toggles: state.toggleValues,
    methods: state.methods?.filter(({ checked }) => checked)
      .map(({ name, value }) => [name, value]),
    countries: state.addressControls?.map(({ kind, country }) => [kind, country]),
  });
}
