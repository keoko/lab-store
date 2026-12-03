export function keyboardTrigger(document, mode) {
  const selector = mode === 'cart'
    ? '.cart-item-edit-link button' : '.checkout-login-form__link';
  return [...document.querySelectorAll(selector)].find((element) => (
    (mode === 'cart' || /sign in/i.test(element.textContent))
    && !element.disabled && element.getBoundingClientRect().height > 0
    && !element.closest('[hidden], [inert]')
  ));
}

export function keyboardCartOptions(product) {
  const wanted = { Color: 'Red', Size: 'S' };
  const options = Object.entries(wanted).map(([label, value]) => product?.options
    ?.find((option) => option.label === label)?.items
    ?.find((choice) => choice.label === value)?.id);
  if (options.some((uid) => !uid)) throw new Error('Configurable keyboard test product options unavailable.');
  return options;
}

// Keep monitoring between Bombadil snapshots: a brief focus escape must not disappear
// when the next key brings focus back into the dialog.
export function keyboardProbe(document, window) {
  if (window.bombadilKeyboardProbe) return window.bombadilKeyboardProbe;
  const mode = window.sessionStorage.getItem('bombadil-keyboard-mode')
    || new URLSearchParams(window.location.search).get('bombadil-keyboard') || 'checkout';
  window.sessionStorage.setItem('bombadil-keyboard-mode', mode);
  const probe = {
    mode,
    stage: 'idle',
    opened: 0,
    escaped: 0,
    tabs: 0,
    restored: 0,
    cycles: 0,
    failures: [],
    requestedAt: 0,
    dialogTabs: 0,
    visited: new Set(),
    trigger: null,
    dialog: null,
    setupError: '',
    seeding: false,
    seeded: false,
  };
  window.bombadilKeyboardProbe = probe;
  const fail = (message) => {
    if (!probe.failures.includes(message)) probe.failures.push(message);
  };
  const visible = (element) => {
    if (!element || element === document.body || element === document.documentElement
      || element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
    const style = window.getComputedStyle(element);
    return element.getClientRects().length > 0
      && style.visibility !== 'hidden' && style.visibility !== 'collapse';
  };
  const check = () => {
    const now = window.performance.now();
    if (probe.stage === 'opening') {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) {
        probe.dialog = dialog;
        probe.opened += 1;
        probe.stage = 'open';
        probe.openedAt = now;
      } else if (now - probe.requestedAt > 15000) {
        fail('Keyboard activation did not open a dialog within 15 seconds.');
      }
    }
    // At Chromium's tab-cycle boundary activeElement can be body (browser chrome),
    // not an actual background control. Check focus escapes to page elements.
    if (probe.stage === 'open' && probe.dialog?.open && document.hasFocus()
      && document.activeElement !== document.body && now - probe.openedAt > 300) {
      if (!probe.dialog.contains(document.activeElement)) fail('Focus escaped the open dialog.');
      else if (!visible(document.activeElement)) fail('Hidden or inert content retained focus.');
    }
    if (probe.stage === 'closing') {
      if (!probe.dialog?.open) {
        probe.stage = 'restoring';
        probe.closedAt = now;
        probe.escaped += 1;
      } else if (now - probe.requestedAt > 2000) {
        fail('Escape did not close the dialog within two seconds.');
      }
    }
    if (probe.stage === 'restoring') {
      if (!probe.trigger?.isConnected || !visible(probe.trigger)) {
        fail('The dialog trigger disappeared; focus restoration was not exercised.');
      } else if (document.activeElement === probe.trigger) {
        probe.restoringSince ??= now;
        if (now - probe.restoringSince >= 300) {
          probe.restored += 1;
          probe.cycles += 1;
          probe.stage = 'complete';
        }
      } else {
        probe.restoringSince = null;
        if (now - probe.closedAt > 1000) {
          fail('Closing the dialog did not restore focus to its trigger.');
        }
      }
    }
  };
  document.addEventListener('keydown', (event) => {
    if (!event.isTrusted) return;
    check();
    if (probe.stage === 'idle' && event.key === 'Enter'
      && event.target === probe.trigger) {
      probe.stage = 'opening';
      probe.requestedAt = window.performance.now();
    } else if (probe.stage === 'open') {
      if (event.key === 'Tab') {
        probe.tabs += 1;
        probe.dialogTabs += 1;
        if (probe.dialog?.contains(event.target)) probe.visited.add(event.target);
      } else if (event.key === 'Escape') {
        probe.stage = 'closing';
        probe.requestedAt = window.performance.now();
      }
    }
    window.setTimeout(check, 50);
  }, true);
  document.addEventListener('focusin', check);
  window.setInterval(check, 50);
  probe.check = check;
  return probe;
}

export function keyboardRunProblems(report) {
  return [
    ...(report.failures || []),
    ...(report.setupError ? [report.setupError] : []),
    ...(!report.opened ? ['No keyboard-opened dialog.'] : []),
    ...(!report.escaped ? ['No Escape dismissal.'] : []),
    ...(!report.restored ? ['No verified focus restoration.'] : []),
    ...(!report.cycles ? ['No complete keyboard cycle.'] : []),
    ...(!(report.tabs >= 3 && report.visited >= 2) ? ['Insufficient dialog focus traversal.'] : []),
  ];
}
