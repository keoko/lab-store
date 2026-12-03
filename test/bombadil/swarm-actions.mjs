import { actions, extract, registerCustomAction } from '@antithesishq/bombadil/browser';
import { swarmProfiles } from './swarm-policy.mjs';

export const swarmState = extract(({ window }) => {
  const storage = window.sessionStorage;
  let mode = storage.getItem('bombadil-swarm-mode');
  if (!mode) {
    mode = new URLSearchParams(window.location.search).get('bombadil-swarm') || 'mixed';
    storage.setItem('bombadil-swarm-mode', mode);
  }
  return {
    mode,
    profile: mode === 'mixed' ? 'mixed' : storage.getItem('bombadil-swarm-profile'),
  };
});

const choose = registerCustomAction('chooseCheckoutSwarm', async (_document, window, profile) => {
  if (swarmProfiles[profile] && !window.sessionStorage.getItem('bombadil-swarm-profile')) {
    window.sessionStorage.setItem('bombadil-swarm-profile', profile);
  }
});

export const chooseSwarm = actions(() => {
  const { mode, profile } = swarmState.current;
  if (profile) return [];
  return (mode === 'random' ? Object.keys(swarmProfiles) : [mode])
    .filter((name) => swarmProfiles[name]).map((name) => choose(name));
});
