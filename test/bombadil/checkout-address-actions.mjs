import { registerCustomAction } from '@antithesishq/bombadil/browser';
import { addressCountryRules } from './checkout-address-policy.mjs';
import { backendProbe } from './checkout-state.mjs';

export const readCountryRules = registerCustomAction('readCheckoutCountryRules', async (_document, window) => {
  const probe = backendProbe(window);
  if (window.location.pathname !== '/checkout' || probe.countryRules || probe.countryRulesLoading) return;
  probe.countryRulesLoading = true;
  try {
    const url = new URL('/scripts/__dropins__/storefront-account/api.js', window.location.origin).href;
    const { getCountries } = await import(url);
    probe.countryRules = addressCountryRules(await getCountries());
  } finally {
    probe.countryRulesLoading = false;
  }
});

export const chooseCountry = registerCustomAction('fuzzCheckoutCountry', async (document, window, kind, value) => {
  if (window.location.pathname !== '/checkout' || !['shipping', 'billing'].includes(kind)) return;
  const element = document.getElementById(`${kind}_country_code`);
  if (!element || element.disabled || element.closest('[hidden], [inert]')
    || element.getBoundingClientRect().height === 0 || element.value === value
    || ![...(element.options || [])]
      .some((option) => option.value === value && !option.disabled)) return;
  element.focus();
  element.value = value;
  element.dispatchEvent(new window.Event('input', { bubbles: true }));
  element.dispatchEvent(new window.Event('change', { bubbles: true }));
  element.blur();
  await new Promise((resolve) => { window.setTimeout(resolve, 3500); });
});
