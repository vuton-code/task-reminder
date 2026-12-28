const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const routePattern = new RegExp(`^/(?:projects(?:/${uuid}(?:/(?:groups|settings|tasks(?:/${uuid})?))?)?|reminders|preferences|invite/[A-Za-z0-9_-]{32,128})$`);
export function safeRoute(value: string | null): string {
  return value && routePattern.test(value) ? value : '/projects';
}
const key = 'pilot.oauth.return';
export function saveReturn(storage: Storage, route: string, now = Date.now()) {
  storage.setItem(key, JSON.stringify({ route: safeRoute(route), expires: now + 600_000 }));
}
export function takeReturn(storage: Storage, now = Date.now()) {
  const raw = storage.getItem(key); storage.removeItem(key);
  try {
    const value = JSON.parse(raw ?? 'null');
    return value && typeof value.route === 'string' && typeof value.expires === 'number' &&
      value.expires > now && value.expires <= now + 600_000 ? safeRoute(value.route) : '/projects';
  } catch { return '/projects'; }
}
export function callbackURL(origin: string, base: string) {
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/.test(base)) throw new Error('Invalid base path');
  return new URL(base, origin).href;
}
export function oauthResult(href: string) {
  const url = new URL(href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const registrationClosed = [url.searchParams, fragment].some(params =>
    params.get('error_code') === 'signup_disabled' ||
    params.get('error_description') === 'Signups not allowed for this instance');
  const failed = registrationClosed || url.searchParams.has('error') || fragment.has('error') || fragment.has('access_token');
  const code = url.searchParams.get('code');
  return { registrationClosed, failed, code, isCallback: failed || code !== null, clean: url.origin + url.pathname };
}
