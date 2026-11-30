import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createApp, seal, unseal, normalizePlayback } from '../lib/app.js';

function fixture() {
  let clock = 1000000;
  const env = { APP_URL: 'https://music.example', SPOTIFY_CLIENT_ID: 'client',
    APP_SECRET: 'ab'.repeat(32),
    UPSTASH_REDIS_REST_URL: 'https://redis.example', UPSTASH_REDIS_REST_TOKEN: 'secret' };
  const prefix = 'miusic:' + createHash('sha256').update(env.APP_URL + env.SPOTIFY_CLIENT_ID).digest('hex').slice(0,20) + ':v2:';
  const storage = new Map(), calls = [];
  const state = { profile: 'owner', rateLimit: false, invalidGrant: false, noContent: false };
  const identity = id => createHash('sha256').update(id).digest('hex');
  const account = (id = 'owner') => { const value = storage.get(prefix + 'account:' + identity(id)); return value ? unseal(value, env.APP_SECRET) : null; };
  const write = (record, id = 'owner') => storage.set(prefix + 'account:' + identity(id), seal(record, env.APP_SECRET));
  const fetcher = async (url, options) => {
    calls.push(url);
    if (url === env.UPSTASH_REDIS_REST_URL) {
      const [cmd, key, value, ...rest] = JSON.parse(options.body);
      let result = null;
      if (cmd === 'GET') result = storage.get(key) ?? null;
      if (cmd === 'GETDEL') { result = storage.get(key) ?? null; storage.delete(key); }
      if (cmd === 'SET') {
        if (!(rest.includes('NX') && storage.has(key))) { storage.set(key, value); result = 'OK'; }
      }
      if (cmd === 'DEL') result = Number(storage.delete(key));
      if (cmd === 'EVAL') { if (storage.get(rest[0]) === rest[1]) result = Number(storage.delete(rest[0])); }
      return Response.json({ result });
    }
    if (url.endsWith('/api/token')) {
      if (state.invalidGrant) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: 'access-secret', refresh_token: 'rotated-refresh-secret', expires_in: 3600 });
    }
    if (url.endsWith('/v1/me')) return Response.json({ id: state.profile, display_name: 'Streamer' });
    if (url.includes('/currently-playing')) {
      if (state.rateLimit) return new Response(null, { status: 429, headers: { 'Retry-After': '40' } });
      if (state.noContent) return new Response(null, { status: 204 });
      return Response.json({ currently_playing_type: 'track', is_playing: true, progress_ms: 3000,
        item: { id: state.trackId || (options.headers.Authorization === 'Bearer access-secret-second' ? 'song-second' : 'song-owner'), name: '<script>safe text</script>', duration_ms: 200000,
          artists: [{ name: 'Artist' }], album: { images: [{ url: 'https://i.scdn.co/cover' }] },
          external_urls: { spotify: 'https://open.spotify.com/track/song' } } });
    }
    throw new Error('Unexpected URL');
  };
  const app = createApp({ env, fetcher, now: () => clock });
  const sessionFor = (id = 'owner') => '__Host_mi_session=' + seal({ kind: 'member', id: identity(id), exp: clock + 10000000 }, env.APP_SECRET);
  const session = sessionFor();
  const keys = new Map();
  const request = (action, options = {}) => app(new Request(env.APP_URL + '/api/' + action, options));
  const seed = (id = 'owner') => {
    const key = seal({ kind: 'widget', id: identity(id), nonce: 'nonce-' + id }, env.APP_SECRET);
    keys.set(id, key);
    write({ widgetKey: key, tokens: { access_token: 'access-secret-' + id,
      refresh_token: 'refresh-secret-' + id, expiresAt: clock + 3600000 }, cache: null }, id);
    return key;
  };
  const playing = (id = 'owner') => request('playing', { headers: { Authorization: 'Bearer ' + keys.get(id) } });
  return { env, app, request, storage, calls, state, account, write, session, sessionFor, identity, prefix, keys, seed, playing,
    advance: ms => { clock += ms; } };
}
test('encrypted storage rejects modified data and does not expose plaintext', () => {
  const key = 'ab'.repeat(32), value = seal({ refresh: 'private-token' }, key);
  assert.equal(value.includes('private-token'), false);
  assert.deepEqual(unseal(value, key), { refresh: 'private-token' });
  const bytes = Buffer.from(value, 'base64url'); bytes[30] ^= 1;
  assert.throws(() => unseal(bytes.toString('base64url'), key));
});
test('unconfigured deployment shows setup without making external requests', async () => {
  const app = createApp({ env: {}, fetcher: () => { throw Error('must not fetch'); } });
  const data = await (await app(new Request('https://music.example/api/status'))).json();
  assert.equal(data.configured, false); assert.ok(data.missing.includes('SPOTIFY_CLIENT_ID'));
});
test('anonymous visitors cannot read widget key or owner controls', async () => {
  const f = fixture(); f.seed();
  assert.deepEqual(await (await f.request('status')).json(), { configured: true, authenticated: false });
  assert.equal((await f.request('playing')).status, 401);
  assert.equal((await f.request('rotate', { method: 'POST', headers: { Origin: f.env.APP_URL } })).status, 401);
});
test('OAuth requires matching browser state and rejects callback replay', async () => {
  const f = fixture();
  const login = await f.request('login');
  const target = new URL(login.headers.get('location'));
  const state = target.searchParams.get('state');
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(target.searchParams.get('redirect_uri'), f.env.APP_URL + '/api/callback');
  const path = 'callback?code=ok&state=' + state;
  const missingCookie = await f.request(path);
  assert.equal(missingCookie.status, 302);
  assert.equal(missingCookie.headers.get('location'), '/?auth=expired');
  assert.equal(f.account(), null);
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] };
  const callback = await f.request(path, { headers });
  assert.equal(callback.status, 302);
  assert.equal(f.account().name, 'Streamer');
  assert.match(callback.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Lax/);
  const replay = await f.request(path, { headers });
  assert.equal(replay.status, 302);
  assert.equal(replay.headers.get('location'), '/?auth=expired');
});
test('another Spotify account cannot replace the owner connection', async () => {
  const f = fixture(); f.seed(); f.state.profile = 'someone-else';
  const login = await f.request('login');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const callback = await f.request('callback?code=ok&state=' + state, {
    headers: { Cookie: login.headers.get('set-cookie').split(';')[0] }
  });
  assert.equal(callback.status, 302);
  assert.equal(f.account().widgetKey, f.keys.get('owner'));
  assert.ok(f.account('someone-else').widgetKey);
  assert.notEqual(f.account('someone-else').widgetKey, f.account().widgetKey);
});
test('playback returns public metadata only and reuses cache with age', async () => {
  const f = fixture(); f.seed();
  const first = await (await f.playing()).json();
  assert.equal(first.track.artist, 'Artist');
  assert.equal(JSON.stringify(first).includes('secret'), false);
  f.advance(1000);
  const cached = await (await f.playing()).json();
  assert.equal(cached.ageMs, 1000);
  assert.equal(f.calls.filter(url => url.includes('/currently-playing')).length, 1);
});
test('expired token refresh persists rotated refresh token', async () => {
  const f = fixture(); f.seed(); f.advance(3600000);
  assert.equal((await f.playing()).status, 200);
  assert.equal(f.account().tokens.refresh_token, 'rotated-refresh-secret');
});
test('expired refresh grant requires reconnect instead of returning stale music', async () => {
  const f = fixture(); f.seed(); f.advance(3600000); f.state.invalidGrant = true;
  assert.equal((await f.playing()).status, 401);
  assert.equal(f.account().tokens, null);
});
test('Spotify rate limit is retained across separate invocations', async () => {
  const f = fixture(); f.seed(); f.state.rateLimit = true;
  const first = await f.playing();
  assert.equal(first.status, 429); assert.equal(first.headers.get('retry-after'), '40');
  assert.equal((await f.playing()).status, 429);
  assert.equal(f.calls.filter(url => url.includes('/currently-playing')).length, 1);
});
test('rotate requires same origin and invalidates old OBS link', async () => {
  const f = fixture(); f.seed();
  const headers = { Cookie: f.session, Origin: 'https://attacker.example' };
  assert.equal((await f.request('rotate', { method: 'POST', headers })).status, 403);
  headers.Origin = f.env.APP_URL;
  assert.equal((await f.request('rotate', { method: 'POST', headers })).status, 200);
  assert.equal((await f.playing()).status, 401);
});
test('disconnect removes persistent account and playback access', async () => {
  const f = fixture(); f.seed();
  assert.equal((await f.request('disconnect', { method: 'POST', headers: {
    Cookie: f.session, Origin: f.env.APP_URL
  } })).status, 200);
  assert.equal(f.account(), null); assert.equal((await f.playing()).status, 401);
});
test('empty playback, ads, paused music, and podcasts are normalized', async () => {
  assert.equal(normalizePlayback(null).track, null);
  assert.equal(normalizePlayback({ currently_playing_type: 'ad', item: {} }).track, null);
  const podcast = normalizePlayback({ currently_playing_type: 'episode', is_playing: false,
    item: { id: 'pod', name: 'Episode', show: { name: 'Show' }, duration_ms: 1234 } });
  assert.equal(podcast.playing, false); assert.equal(podcast.track.artist, 'Show');
  const f = fixture(); f.seed(); f.state.noContent = true;
  assert.equal((await (await f.playing()).json()).track, null);
});

test('two sessions see only their own account, link and settings', async () => {
  const f = fixture(); f.seed(); f.seed('second');
  for (const id of ['owner', 'second']) {
    const response = await f.request('status?userId=' + (id === 'owner' ? 'second' : 'owner'), {
      headers: { Cookie: f.sessionFor(id) }
    });
    const data = await response.json();
    assert.equal(data.widgetKey, f.keys.get(id));
    assert.equal(JSON.stringify(data).includes('refresh-secret'), false);
  }
});
test('OBS links choose their own playback even with another users session cookie', async () => {
  const f = fixture(); f.seed(); f.seed('second');
  const response = await f.request('playing?userId=second', { headers: {
    Authorization: 'Bearer ' + f.keys.get('owner'), Cookie: f.sessionFor('second')
  } });
  assert.equal((await response.json()).track.id, 'song-owner');
  assert.equal((await (await f.playing('second')).json()).track.id, 'song-second');
  assert.notEqual(f.account().cache.track.id, f.account('second').cache.track.id);
});
test('rotating or disconnecting one account leaves another accounts link working', async () => {
  const f = fixture(); f.seed(); f.seed('second');
  const headers = { Cookie: f.session, Origin: f.env.APP_URL };
  const secondKey = f.account('second').widgetKey;
  assert.equal((await f.request('rotate?userId=second', { method: 'POST', headers })).status, 200);
  assert.equal(f.account('second').widgetKey, secondKey);
  assert.equal((await f.playing()).status, 401);
  assert.equal((await f.playing('second')).status, 200);
  assert.equal((await f.request('disconnect?userId=second', { method: 'POST', headers })).status, 200);
  assert.equal(f.account(), null);
  assert.equal((await f.playing('second')).status, 200);
});
test('preferences are validated, saved and scoped by the signed session', async () => {
  const f = fixture(); f.seed(); f.seed('second');
  const headers = { Cookie: f.session, Origin: f.env.APP_URL, 'Content-Type': 'application/json' };
  const settings = { theme: 'glass', hidePaused: false, userId: 'second' };
  assert.equal((await f.request('settings', { method: 'POST', headers, body: JSON.stringify(settings) })).status, 200);
  assert.deepEqual(f.account().settings, { theme: 'glass', hidePaused: false });
  assert.equal(f.account('second').settings, undefined);
  const status = await (await f.request('status', { headers })).json();
  assert.deepEqual(status.settings, { theme: 'glass', hidePaused: false });
  for (const body of ['null', '{}', '{"theme":"bad","hidePaused":true}', '{"theme":"dark","hidePaused":"false"}']) {
    assert.equal((await f.request('settings', { method: 'POST', headers, body })).status, 400);
  }
  assert.equal((await f.request('settings', { method: 'POST', headers: { Origin: f.env.APP_URL }, body: JSON.stringify(settings) })).status, 401);
});
test('refresh tokens and account locks are isolated', async () => {
  const f = fixture(); f.seed(); f.seed('second');
  f.storage.set(f.prefix + 'lock:' + f.identity('owner'), 'busy');
  assert.equal((await f.playing()).status, 503);
  assert.equal((await f.playing('second')).status, 200);
  f.storage.delete(f.prefix + 'lock:' + f.identity('owner'));
  f.advance(3600000);
  const before = f.account('second').tokens.refresh_token;
  assert.equal((await f.playing()).status, 200);
  assert.equal(f.account('second').tokens.refresh_token, before);
});
test('widget credentials cannot authorize account management; sessions cannot play widgets', async () => {
  const f = fixture(); f.seed();
  const headers = { Cookie: '__Host_mi_session=' + f.keys.get('owner'), Origin: f.env.APP_URL };
  assert.equal((await f.request('disconnect', { method: 'POST', headers })).status, 401);
  const token = f.session.split('=')[1];
  assert.equal((await f.request('playing', { headers: { Authorization: 'Bearer ' + token } })).status, 401);
  const bytes = Buffer.from(f.keys.get('owner'), 'base64url'); bytes[30] ^= 1;
  assert.equal((await f.request('playing', { headers: { Authorization: 'Bearer ' + bytes.toString('base64url') } })).status, 401);
});
test('reconnecting preserves that accounts link and preferences', async () => {
  const f = fixture(); f.seed(); f.seed('second');
  const record = f.account(); record.settings = { theme: 'light', hidePaused: false }; f.write(record);
  const login = await f.request('login');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const callback = await f.request('callback?code=ok&state=' + state, { headers: {
    Cookie: login.headers.get('set-cookie').split(';')[0]
  } });
  assert.equal(callback.status, 302);
  assert.equal(f.account().widgetKey, f.keys.get('owner'));
  assert.deepEqual(f.account().settings, record.settings);
  assert.equal(f.account('second').tokens.access_token, 'access-secret-second');
});
test('expired sessions cannot read private status or mutate records', async () => {
  const f = fixture(); f.seed(); f.advance(10000001);
  assert.equal((await (await f.request('status', { headers: { Cookie: f.session } })).json()).authenticated, false);
  assert.equal((await f.request('rotate', { method: 'POST', headers: {
    Cookie: f.session, Origin: f.env.APP_URL
  } })).status, 401);
});

test('track switch is visible at five seconds instead of waiting for the old cache', async () => {
  const f = fixture(); f.seed();
  const first = await (await f.playing()).json();
  f.state.trackId = 'next-song';
  f.advance(5000);
  const next = await (await f.playing()).json();
  assert.notEqual(first.track.id, next.track.id);
  assert.equal(next.track.id, 'next-song');
});
test('staggered OBS poll uses cache age to catch the next refresh', async () => {
  const f = fixture(); f.seed();
  await f.playing();
  f.advance(4000);
  const cached = await (await f.playing()).json();
  assert.equal(cached.ageMs, 4000);
  assert.equal(cached.nextPollMs, 1000);
  assert.equal(f.calls.filter(url => url.includes('/currently-playing')).length, 1);
});
test('empty Spotify results expire quickly during a track transition', async () => {
  const f = fixture(); f.seed(); f.state.noContent = true;
  const empty = await (await f.playing()).json();
  assert.equal(empty.track, null);
  f.state.noContent = false;
  f.advance(1000);
  assert.ok((await (await f.playing()).json()).track);
});

test('missing OAuth cookie returns to dashboard with retry guidance without exchanging a token', async () => {
  const f = fixture();
  const login = await f.request('login');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const response = await f.request('callback?code=private-code&state=' + state);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/?auth=expired');
  assert.equal(f.calls.some(url => url.endsWith('/api/token')), false);
  assert.equal(f.account(), null);
});
test('API JSON explicitly declares UTF-8', async () => {
  const f = fixture();
  const response = await f.request('playing');
  assert.match(response.headers.get('content-type'), /charset=utf-8/i);
  assert.equal(typeof (await response.json()).error, 'string');
});

test('mismatched OAuth state cannot connect an account even with a valid browser cookie', async () => {
  const f = fixture();
  const login = await f.request('login');
  const response = await f.request('callback?code=private-code&state=wrong-state', {
    headers: { Cookie: login.headers.get('set-cookie').split(';')[0] }
  });
  assert.equal(response.headers.get('location'), '/?auth=expired');
  assert.equal(f.account(), null);
  assert.equal(f.calls.some(url => url.endsWith('/api/token')), false);
});
test('expired OAuth state returns recovery page without exchanging authorization code', async () => {
  const f = fixture();
  const login = await f.request('login');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  f.advance(600001);
  const response = await f.request('callback?code=private-code&state=' + state, {
    headers: { Cookie: login.headers.get('set-cookie').split(';')[0] }
  });
  assert.equal(response.headers.get('location'), '/?auth=expired');
  assert.equal(f.account(), null);
  assert.equal(f.calls.some(url => url.endsWith('/api/token')), false);
});
test('OAuth provider failure returns a safe fixed message without leaking code', async () => {
  const f = fixture(); f.state.invalidGrant = true;
  const login = await f.request('login');
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const response = await f.request('callback?code=private-code&state=' + state, {
    headers: { Cookie: login.headers.get('set-cookie').split(';')[0] }
  });
  assert.equal(response.headers.get('location'), '/?auth=expired');
  assert.equal(response.headers.get('location').includes('private-code'), false);
  assert.equal(f.account(), null);
});
