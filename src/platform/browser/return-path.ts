/**
 * Page to come back to after signing in, for links opened while signed out (the attendance QR read by the phone camera).
 * Only for a few minutes and only for the paths below, so a stale tab or a crafted link cannot steer the login.
 */
const KEY = 'login_return_path';
const ALLOWED = ['/student/attendance'];
const KEEP_MS = 5 * 60_000;

export function rememberReturnPath(path: string, now = Date.now()): void {
  if (!ALLOWED.includes(path)) return;
  try { sessionStorage.setItem(KEY, `${now} ${path}`); } catch { /* storage blocked: the student opens the page from the menu */ }
}

/** The remembered page, once; null when there is none or it is old. */
export function takeReturnPath(now = Date.now()): string | null {
  try {
    const [at, path] = (sessionStorage.getItem(KEY) ?? '').split(' ');
    sessionStorage.removeItem(KEY);
    return ALLOWED.includes(path) && now - Number(at) < KEEP_MS ? path : null;
  } catch { return null; }
}
