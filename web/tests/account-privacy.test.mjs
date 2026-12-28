import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAccountPrivacy } from '../scripts/account-privacy-core.mjs';
const url = 'https://bsadzpxnfognmzrmpuga.supabase.co';
const own = '11111111-1111-4111-8111-111111111111';
const peer = '22222222-2222-4222-8222-222222222222';
function fixture({ leak = false, writeAllowed = false, baseline = false, expired = false } = {}) {
  const calls = [];
  const token = 'fixture.' + Buffer.from(JSON.stringify({iss: url + '/auth/v1', sub: own,
    exp: Math.floor(Date.now()/1000) + (expired ? -1 : 3600)})).toString('base64url') + '.fixture';
  return { calls, args: { url, key: 'sb_publishable_fixture', token, peerId: peer, fetcher: async (path, options) => {
    calls.push({path, options});
    const write = options.method === 'PATCH';
    const filtered = path.includes('id=eq.');
    const data = write ? {code: writeAllowed ? '23502' : '42501'} :
      filtered ? (leak ? [{id: peer}] : []) : [{id: baseline ? peer : own}];
    return new Response(JSON.stringify(data), {status: write ? (writeAllowed ? 400 : 403) : 200,
      headers: {date: new Date().toUTCString()}});
  } } };
}
test('checks isolation without changing data or returning credentials', async () => {
  const {args, calls} = fixture(); const result = await checkAccountPrivacy(args);
  assert.ok(result.results.every(r => r.passed)); assert.equal(calls.length, 3);
  assert.equal(calls[2].options.body, '{"display_name":null}');
  assert.ok(calls.every(c => c.path.startsWith(url + '/rest/v1/') && c.options.redirect === 'error'));
  assert.ok(!JSON.stringify(result).includes(args.token));
});
test('identification validates own profile and performs no writes', async () => {
  const {args, calls} = fixture(); delete args.peerId;
  assert.deepEqual(await checkAccountPrivacy(args), {profileId: own}); assert.equal(calls.length, 1);
});
test('detects leaked peer profile', async () => {
  const {args} = fixture({leak: true}); assert.equal((await checkAccountPrivacy(args)).results[1].passed, false);
});
test('does not credit constraint failure as permission protection', async () => {
  const {args} = fixture({writeAllowed: true}); assert.equal((await checkAccountPrivacy(args)).results[2].passed, false);
});
test('rejects same-account and malformed peer IDs before requests', async () => {
  for (const peerId of [own, 'not-a-uuid']) {
    const {args, calls} = fixture(); await assert.rejects(() => checkAccountPrivacy({...args, peerId}), /OTHER/);
    assert.equal(calls.length, 0);
  }
});
test('rejects another destination before sending credentials', async () => {
  const {args, calls} = fixture(); await assert.rejects(() => checkAccountPrivacy({...args,url:'https://invalid.example'}), /destination/);
  assert.equal(calls.length, 0);
});
test('requires own profile baseline', async () => {
  const {args, calls} = fixture({baseline:true}); await assert.rejects(() => checkAccountPrivacy(args), /exactly/); assert.equal(calls.length,1);
});
test('expired sessions and network errors never pass', async () => {
  const {args} = fixture({expired:true}); await assert.rejects(() => checkAccountPrivacy(args), /expiry/);
  args.fetcher = async () => { throw new Error('offline'); }; await assert.rejects(() => checkAccountPrivacy(args), /offline/);
});
