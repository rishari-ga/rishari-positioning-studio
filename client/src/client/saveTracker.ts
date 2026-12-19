import { useSyncExternalStore } from 'react';

// Tracks every answer save across screens, so a save that fails after the client has moved on is never silent.
type Failure = { key: string; message: string; retry: () => Promise<void>; invalid: boolean };
const flushers = new Map<string, () => Promise<void>>();   // fields on screen with possibly unsaved typing
const inFlight = new Map<string, Promise<void>>();
const failures = new Map<string, Failure>();
const listeners = new Set<() => void>();
// Add/edit forms on screen (a persona, a product or service, a connection) that hold typing not yet saved.
// A form may pass commit: it saves itself on Continue instead of stopping the client (returns an error message or null).
const openForms = new Map<string, { label: string; dirty: () => boolean; commit?: () => Promise<string | null> }>();
let lastFormError: string | null = null;
let snapshot = { saving: 0, failed: [] as Failure[] };
const emit = () => { snapshot = { saving: inFlight.size, failed: [...failures.values()] }; listeners.forEach((l) => l()); };

export const saveTracker = {
  register(key: string, flush: () => Promise<void>) { flushers.set(key, flush); return () => { if (flushers.get(key) === flush) flushers.delete(key); }; },
  track(key: string, p: Promise<void>) { inFlight.set(key, p); emit(); void p.finally(() => { if (inFlight.get(key) === p) inFlight.delete(key); emit(); }); },
  // invalid: the server rejected the answer itself (for example, a web address it can't read), so retrying won't help.
  fail(key: string, message: string, retry: () => Promise<void>, invalid = false) { failures.set(key, { key, message, retry, invalid }); emit(); },
  ok(key: string) { if (failures.delete(key)) emit(); },
  // Save everything on screen and wait for every save in progress. Returns true when nothing is left unsaved.
  async settle(): Promise<boolean> {
    await Promise.all([...flushers.values()].map((f) => f().catch(() => undefined)));
    await Promise.all([...inFlight.values()].map((p) => p.catch(() => undefined)));
    return failures.size === 0;
  },
  // The first rejected answer's message, so the screen can say what to fix instead of blaming the connection.
  invalidMessage(): string | null { return [...failures.values()].find((f) => f.invalid)?.message ?? null; },
  registerForm(key: string, label: string, dirty: () => boolean, commit?: () => Promise<string | null>) { openForms.set(key, { label, dirty, commit }); return () => { openForms.delete(key); }; },
  // Saves every open form that can save itself. False when one of them failed; formError() says why.
  async commitForms(): Promise<boolean> {
    lastFormError = null;
    for (const f of [...openForms.values()]) {
      if (!f.commit || !f.dirty()) continue;
      const err = await f.commit();
      if (err) { lastFormError = err; return false; }
    }
    return true;
  },
  formError(): string | null { return lastFormError; },
  // Label of the first open form with unsaved typing, or null. Continue and Back stop here instead of discarding it.
  dirtyForm(): string | null { for (const f of openForms.values()) if (!f.commit && f.dirty()) return f.label; return null; },
  async retryAll() { await Promise.all([...failures.values()].map((f) => f.retry().catch(() => undefined))); },
  get unsaved() { return inFlight.size > 0 || failures.size > 0; },
};

export function useSaveState() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => snapshot);
}

// Warn before closing the tab while anything is saving or failed to save.
window.addEventListener('beforeunload', (e) => { if (saveTracker.unsaved) { e.preventDefault(); e.returnValue = ''; } });
