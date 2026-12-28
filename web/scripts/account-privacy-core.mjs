// Local test helper only; never imported by the application.
import { CheckStopped } from './session-replay-core.mjs';
const destination = 'https://bsadzpxnfognmzrmpuga.supabase.co';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function stop(message) { throw new CheckStopped(message); }
export async function checkAccountPrivacy({ url, key, token, peerId, fetcher = fetch }) {
  if (url !== destination) stop('Unexpected pilot destination.');
  let claims;
  try { claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); }
  catch { stop('Sign in again before running this check.'); }
  if (claims.iss !== url + '/auth/v1' || !uuid.test(claims.sub) || !Number.isFinite(claims.exp))
    stop('This session does not belong to the pilot.');
  if (peerId !== undefined && (!uuid.test(peerId) || peerId.toLowerCase() === claims.sub.toLowerCase()))
    stop('Enter the OTHER browser account profile ID. The two IDs must differ.');
  async function request(path, method = 'GET', body) {
    const response = await fetcher(url + '/rest/v1/' + path, {
      method, headers: { apikey: key, Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json', Prefer: 'return=representation' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    const serverTime = Date.parse(response.headers.get('date') ?? '');
    if (!Number.isFinite(serverTime) || claims.exp * 1000 - serverTime < 60000)
      stop('Session is near expiry or server time is unavailable. Sign in again and retry.');
    let data;
    try { data = await response.json(); } catch { stop('Unexpected server response. No pass recorded.'); }
    return { status: response.status, data };
  }
  const own = await request('profiles?select=id');
  if (own.status !== 200 || !Array.isArray(own.data) || own.data.length !== 1 || own.data[0].id !== claims.sub)
    stop('The session did not read exactly its own profile. Check needs investigation.');
  if (peerId === undefined) return { profileId: claims.sub };
  const path = 'profiles?id=eq.' + encodeURIComponent(peerId) + '&select=id';
  const read = await request(path);
  // NOT NULL prevents any persisted change even if direct UPDATE grants are accidentally enabled.
  const write = await request(path, 'PATCH', { display_name: null });
  return { results: [
    { check: 'Profile list contains only this account', passed: true },
    { check: 'Other account profile is hidden', passed: read.status === 200 && Array.isArray(read.data) && read.data.length === 0 },
    { check: 'Direct profile edits are forbidden', passed: write.status === 403 && write.data?.code === '42501' },
  ] };
}
