// Test helper only; not imported by the application or included in its production build.
export class CheckStopped extends Error {}
function stop(message) { throw new CheckStopped(message); }
function claimsOf(token) {
  try { return JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); }
  catch { stop('No usable session token was found. Sign in again, then retry.'); }
}
export async function executeReplayCheck({ url, key, token, fetcher = fetch, signOut, projectId }) {
  // Fixed destination: never forward the captured credential to a supplied arbitrary host.
  if (url !== 'https://bsadzpxnfognmzrmpuga.supabase.co') stop('The pilot destination does not match. Check stopped.');
  const claims = claimsOf(token);
  if (claims.iss !== url + '/auth/v1' || typeof claims.sub !== 'string' || !Number.isFinite(claims.exp))
    stop('This session does not belong to the pilot. Check stopped.');
  async function request(path, body) {
    const response = await fetcher(url + '/rest/v1/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    let data;
    try { data = await response.json(); } catch { stop('The server returned an unexpected response. Check stopped.'); }
    const serverTime = Date.parse(response.headers.get('date') ?? '');
    if (!Number.isFinite(serverTime) || claims.exp * 1000 - serverTime < 60_000)
      stop('The token is too close to expiry, or server time is unavailable. Sign in again and retry.');
    return { status: response.status, data };
  }
  const profilePath = 'profiles?select=id';
  const before = await request(profilePath);
  if (before.status !== 200 || !Array.isArray(before.data) || before.data.length !== 1 || before.data[0].id !== claims.sub)
    stop('The starting session could not read exactly its own profile. Check stopped before sign-out.');
  if (projectId !== undefined) {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(projectId))
      stop('Enter only the original project A ID.');
    const id = projectId.toLowerCase();
    const scope = { p_project_id: id };
    const projects = await request('rpc/list_projects', {});
    const members = await request('rpc/list_members', scope);
    const project = Array.isArray(projects.data) && projects.data.find(p => p.id === id);
    if (projects.status !== 200 || project?.role !== 'owner' || project.name !== 'Private isolation test' ||
        members.status !== 200 || !Array.isArray(members.data) || members.data.length !== 1 || members.data[0].role !== 'owner')
      stop('Check account B and the original project A ID. No sign-out performed.');
    // A missing request ID fails validation before any group can be created.
    const probe = { ...scope, p_name: null, p_membership_ids: [], p_project_version: project.version, p_request_id: null };
    const baseline = await request('rpc/create_group', probe);
    if (baseline.status !== 400 || baseline.data?.code !== '22023')
      stop('Group validation baseline failed. No sign-out performed.');
    await signOut();
    const [list, roster, write] = await Promise.all([
      request('rpc/list_projects', {}), request('rpc/list_members', scope), request('rpc/create_group', probe)
    ]);
    const hidden = r => r.status === 200 && Array.isArray(r.data) && r.data.length === 0;
    return [
      { check: 'Old session cannot list projects', passed: hidden(list) },
      { check: 'Old session cannot list project members', passed: hidden(roster) },
      { check: 'Old session denied group creation before validation', passed: write.status === 403 && write.data?.code === '42501' },
    ];
  }
  const bootstrap = await request('rpc/bootstrap_profile', {});
  if (bootstrap.status !== 200 || bootstrap.data?.id !== claims.sub)
    stop('Profile bootstrap did not pass before sign-out. Check stopped.');
  // Invalid preferences cannot change data. A valid session must reach input validation;
  // a revoked session must be denied BEFORE that validation (42501, not 22023).
  const validation = await request('rpc/update_preferences', { display_name: null, timezone: null });
  if (validation.status !== 400 || validation.data?.code !== '22023')
    stop('The preferences endpoint did not pass its starting check. No preferences were changed.');
  await signOut(); // Real application Sign out button, not a simulated client-only logout.
  const [read, create, change] = await Promise.all([
    request(profilePath), request('rpc/bootstrap_profile', {}),
    request('rpc/update_preferences', { display_name: null, timezone: null }),
  ]);
  return [
    { check: 'Old token cannot read profiles', passed: read.status === 200 && Array.isArray(read.data) && read.data.length === 0 },
    { check: 'Old token cannot bootstrap a profile', passed: create.status === 403 && create.data?.code === '42501' },
    { check: 'Old token cannot update preferences', passed: change.status === 403 && change.data?.code === '42501' },
  ];
}
