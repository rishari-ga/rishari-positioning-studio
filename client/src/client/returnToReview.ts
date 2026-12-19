// Remembers that the client jumped from "Check and submit" or "Check how it connects" into a chapter,
// so every screen can offer the way back to the page they came from.
const KEY = 'rishari.returnToReview';
export type ReturnTarget = 'review' | 'connections';
const read = (): { pid: string; to: ReturnTarget } | null => {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const [pid, to] = raw.split('|');
    return { pid, to: to === 'connections' ? 'connections' : 'review' };
  } catch { return null; }
};
export const returnToReview = {
  start(pid: string, to: ReturnTarget = 'review') { try { sessionStorage.setItem(KEY, `${pid}|${to}`); } catch { /* storage unavailable */ } },
  clear() { try { sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ } },
  active(pid: string) { return read()?.pid === pid; },
  // Where the "Back to ..." button goes, or null when the client didn't jump in from a check page.
  target(pid: string): ReturnTarget | null { const r = read(); return r?.pid === pid ? r.to : null; },
};
