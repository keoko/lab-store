// Records a drop-in call in `calls` and its outcome once it settles. `settled` never rejects.
export function track(calls, label, promise) {
  const entry = { label };
  calls.push(entry);
  const settled = promise.then(
    () => { entry.outcome = { status: 'fulfilled' }; },
    (reason) => { entry.outcome = { status: 'rejected', reason }; },
  );
  return { entry, settled };
}
