const contextPrefix = 'Checkout feedback pending: ';

export function feedbackContext(page, error) {
  const { at, operation, messages } = error;
  return contextPrefix + JSON.stringify({
    page, at, operation, messages,
  });
}

export function feedbackViolationErrors(violation) {
  if (!violation || typeof violation !== 'object') return [];
  const pending = violation.Eventually?.subformula?.Thunk?.function;
  if (violation.Eventually?.reason?.TimedOut !== undefined
    && typeof pending === 'string' && pending.startsWith(contextPrefix)) {
    try {
      return [JSON.parse(pending.slice(contextPrefix.length))];
    } catch {
      return [];
    }
  }
  return Object.values(violation).flatMap(feedbackViolationErrors);
}

export function emailRequestValue(operation, url, body) {
  if (!/^(setGuestEmail(?:OnCart)?|isEmailAvailable)$/i.test(operation)) return null;
  try {
    const variables = body
      ? JSON.parse(body).variables
      : JSON.parse(new URL(url, 'http://localhost').searchParams.get('variables') || 'null');
    return typeof variables?.email === 'string' ? variables.email : null;
  } catch {
    return null;
  }
}
