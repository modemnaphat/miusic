import { randomBytes, createHash, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';

const random = () => randomBytes(32).toString('base64url');
const same = (a, b) => {
  const left = Buffer.from(String(a || '')), right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
};
export function seal(value, secret) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}
export function unseal(value, secret) {
  const data = Buffer.from(value, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), data.subarray(0, 12));
  decipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString());
}
class Problem extends Error {
  constructor(status, message, retryAfter) { super(message); this.status = status; this.retryAfter = retryAfter; }
}
export function normalizePlayback(data, now = Date.now()) {
  const item = data?.item;
  if (!item || !['track', 'episode'].includes(data.currently_playing_type)) {
    return { playing: false, track: null, fetchedAt: now };
  }
  return {
    playing: Boolean(data.is_playing), progress: data.progress_ms || 0,
    duration: item.duration_ms || 0, fetchedAt: now,
    track: {
      id: item.id, title: item.name,
      artist: item.artists?.map(a => a.name).join(', ') || item.show?.name || 'Podcast',
      image: item.album?.images?.[0]?.url || item.images?.[0]?.url || '',
      url: item.external_urls?.spotify || ''
    }
  };
}
export function createApp({ env = process.env, fetcher = fetch, now = Date.now } = {}) {
  const required = ['APP_URL', 'SPOTIFY_CLIENT_ID', 'APP_SECRET',
    'SUPABASE_URL', 'SUPABASE_SECRET_KEY'];
  const origin = (env.APP_URL || '').replace(/\/$/, '');
  const prefix = 'miusic:' + createHash('sha256').update(origin + (env.SPOTIFY_CLIENT_ID || '')).digest('hex').slice(0, 20) + ':v2:';
  const json = (data, status = 200, headers = {}) => Response.json(data, { status,
    headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', ...headers } });
  const redirect = (to, cookie) => new Response(null, { status: 302, headers: {
    Location: to, 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {})
  } });
  const cookie = (name, value, seconds) => name + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds;
  const cookies = req => Object.fromEntries((req.headers.get('cookie') || '').split(';').map(s => {
    const i = s.indexOf('='); return [s.slice(0, i).trim(), s.slice(i + 1)];
  }));
  async function network(url, options = {}) {
    return fetcher(url, { ...options, signal: AbortSignal.timeout(7000) });
  }
  async function supabaseRpc(name, params) {
    const res = await network(env.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/rpc/' + name, { method: 'POST',
      headers: { apikey: env.SUPABASE_SECRET_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(params) });
    if (!res.ok) {
      let upstreamMessage;
      try {
        const body = await res.clone().json();
        const message = typeof body.error === 'string' ? body.error : body.message;
        if (typeof message === 'string') upstreamMessage = message.replace(/[A-Za-z0-9_-]{24,}/g, '[redacted]').slice(0, 160);
      } catch {}
      const error = new Problem(503, 'ที่เก็บข้อมูลไม่พร้อมใช้งาน กรุณาลองอีกครั้ง');
      error.upstreamStatus = res.status;
      error.upstreamMessage = upstreamMessage;
      throw error;
    }
    return res.json();
  }
  async function kv(...command) {
    const [operation, ...args] = command;
    const params = { p_command: operation, p_key: args[0] };
    if (operation === 'SET') {
      params.p_value = args[1];
      const nx = args.includes('NX'), exIndex = args.indexOf('EX');
      if (nx) params.p_only_if_absent = true;
      if (exIndex >= 0) params.p_ttl_seconds = Number(args[exIndex + 1]);
    } else if (operation === 'EVAL') {
      params.p_command = 'COMPARE_DELETE';
      params.p_key = args[2];
      params.p_expected_value = args[3];
    } else if (!['GET', 'GETDEL', 'DEL'].includes(operation)) {
      throw new Problem(500, 'Unsupported storage operation');
    }
    const data = await supabaseRpc('miusic_kv_command', params);
    return data.result;
  }
  const getRecord = async id => {
    const data = await kv('GET', prefix + 'account:' + id);
    return data ? unseal(data, env.APP_SECRET) : null;
  };
  const saveRecord = (id, data) => supabaseRpc('miusic_save_account', {
    p_key: prefix + 'account:' + id,
    p_value: seal(data, env.APP_SECRET),
    p_cache_fetched_at: data.cache?.fetchedAt ?? null,
    p_cache_has_track: Boolean(data.cache?.track)
  });
  const youtubeRecordKey = id => prefix + 'youtube:' + id;
  const getYoutubeRecord = async id => {
    const data = await kv('GET', youtubeRecordKey(id));
    return data ? unseal(data, env.APP_SECRET) : null;
  };
  const saveYoutubeRecord = (id, data) => kv('SET', youtubeRecordKey(id), seal(data, env.APP_SECRET));
  function member(req) {
    try {
      const session = unseal(cookies(req).__Host_mi_session, env.APP_SECRET);
      return session.kind === 'member' && session.exp > now() && /^[a-f0-9]{64}$/.test(session.id) ? session.id : null;
    } catch { return false; }
  }
  function needMember(req) {
    const id = member(req);
    if (!id) throw new Problem(401, 'กรุณาเข้าสู่ระบบด้วย Spotify');
    return id;
  }
  const widgetKey = id => seal({ kind: 'widget', id, nonce: random() }, env.APP_SECRET);
  const youtubeWidgetKey = id => seal({ kind: 'youtube-widget', id, nonce: random() }, env.APP_SECRET);
  const youtubeWriterKey = id => seal({ kind: 'youtube-writer', id, nonce: random() }, env.APP_SECRET);
  function normalizeYoutubeState(data) {
    if (!data || typeof data !== 'object' || typeof data.playing !== 'boolean') {
      throw new Problem(400, 'YouTube Music status is invalid');
    }
    let track = null;
    if (data.track !== null && data.track !== undefined) {
      const item = data.track;
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id ||
          typeof item.title !== 'string' || !item.title.trim() || typeof item.artist !== 'string') {
        throw new Problem(400, 'YouTube Music track data is invalid');
      }
      let image = '';
      try {
        const candidate = new URL(item.image);
        if (candidate.protocol === 'https:' && (candidate.hostname === 'lh3.googleusercontent.com' || candidate.hostname.endsWith('.googleusercontent.com') || candidate.hostname === 'yt3.ggpht.com' || candidate.hostname.endsWith('.ytimg.com'))) image = candidate.href.slice(0, 2048);
      } catch {}
      const url = typeof item.url === 'string' && item.url.length <= 512 ? item.url : '';
      track = { id: item.id.slice(0, 256), title: item.title.trim().slice(0, 300),
        artist: item.artist.trim().slice(0, 300) || 'Unknown artist', image, url };
    }
    const number = value => Number.isFinite(value) && value >= 0 ? Math.min(value, 86400000) : 0;
    return { playing: data.playing && Boolean(track), progress: number(data.progress),
      duration: number(data.duration), track, fetchedAt: now() };
  }
  async function withLock(id, work) {
    const lock = random();
    let acquired = false;
    // OAuth callback can overlap with a playback refresh or another dashboard
    // request. Wait briefly for that short-lived account lock instead of
    // failing the Spotify callback on the first collision.
    for (let attempt = 0; attempt < 16; attempt++) {
      if (await kv('SET', prefix + 'lock:' + id, lock, 'NX', 'EX', 90)) {
        acquired = true;
        break;
      }
      if (attempt < 15) await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (!acquired) {
      throw new Problem(503, 'กำลังอัปเดตข้อมูล กรุณารอสักครู่', 3);
    }
    try { return await work(); }
    finally {
      await kv('EVAL', "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", 1, prefix + 'lock:' + id, lock);
    }
  }
  async function tokenRequest(params) {
    const res = await network('https://accounts.spotify.com/api/token', { method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: env.SPOTIFY_CLIENT_ID, ...params }).toString() });
    if (res.status === 429) throw new Problem(429, 'Spotify ขอให้พักการเรียกข้อมูล', Number(res.headers.get('retry-after')) || 30);
    const data = await res.json();
    if (!res.ok) {
      if (data.error === 'invalid_grant') throw new Problem(401, 'สิทธิ์ Spotify หมดอายุ กรุณาเชื่อมบัญชีอีกครั้ง');
      throw new Problem(502, 'เชื่อม Spotify ไม่สำเร็จ ตรวจ Client ID และ Redirect URI');
    }
    return data;
  }
  // Share a short snapshot across preview/OBS without adding another full polling interval.
  const cacheLifetime = cache => cache?.track ? 2000 : 1000;
  const cacheFresh = cache => cache && now() - cache.fetchedAt < cacheLifetime(cache);
  const playbackResponse = (cache, pollAfterMs) => {
    const ageMs = Math.max(0, now() - cache.fetchedAt);
    return json({ ...cache, ageMs, nextPollMs: pollAfterMs ?? Math.max(250, cacheLifetime(cache) - ageMs) });
  };
  async function playback(req) {
    const key = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
    let link;
    try { if (key.length < 1024) link = unseal(key, env.APP_SECRET); } catch {}
    if (link?.kind !== 'widget' || !/^[a-f0-9]{64}$/.test(link.id)) throw new Problem(401, 'ลิงก์วิดเจ็ตไม่ถูกต้อง');
    const id = link.id;
    const lock = random();
    const gate = await supabaseRpc('miusic_playback_gate', {
      p_account_key: prefix + 'account:' + id,
      p_lock_key: prefix + 'lock:' + id,
      p_lock_value: lock,
      p_ttl_seconds: 90
    });
    let record = gate?.result ? unseal(gate.result, env.APP_SECRET) : null;
    try {
      if (!record || !same(key, record.widgetKey)) throw new Problem(401, 'Widget link is invalid or revoked');
      if (!record.tokens) throw new Problem(401, 'Reconnect Spotify to continue');
      if (record.retryAt > now()) throw new Problem(429, 'Spotify asked us to slow down', Math.ceil((record.retryAt - now()) / 1000));
      if (cacheFresh(record.cache)) {
        if (gate.acquired) await saveRecord(id, record);
        return playbackResponse(record.cache);
      }
      if (!gate.acquired) {
        if (record.cache) return playbackResponse(record.cache, 1000);
        // A sibling OBS/dashboard poll owns the cold-cache refresh. Return a
        // successful no-op response so this client waits its normal interval
        // without showing an error or issuing an accelerated retry.
        return json({ refreshing: true, nextPollMs: 2000 });
      }
      try {
        async function refresh() {
          const next = await tokenRequest({ grant_type: 'refresh_token', refresh_token: record.tokens.refresh_token });
          record.tokens = { access_token: next.access_token,
            refresh_token: next.refresh_token || record.tokens.refresh_token,
            expiresAt: now() + next.expires_in * 1000 };
          // Save rotated refresh tokens before the next network request.
          await saveRecord(id, record);
        }
        if (record.tokens.expiresAt < now() + 60000) await refresh();
        const read = () => network('https://api.spotify.com/v1/me/player/currently-playing?additional_types=episode', {
          headers: { Authorization: 'Bearer ' + record.tokens.access_token }
        });
        let res = await read();
        if (res.status === 401) { await refresh(); res = await read(); }
        if (res.status === 429) throw new Problem(429, 'Spotify ขอให้พักการเรียกข้อมูล', Number(res.headers.get('retry-after')) || 30);
        if (res.status === 401) throw new Problem(401, 'กรุณาเชื่อม Spotify อีกครั้ง');
        if (res.status === 403) throw new Problem(403, 'Spotify ไม่อนุญาต ตรวจบัญชี Premium และสิทธิ์ของแอป');
        if (!res.ok) throw new Problem(502, 'Spotify ไม่พร้อมใช้งานชั่วคราว');
        record.cache = normalizePlayback(res.status === 204 ? null : await res.json(), now());
        record.retryAt = 0;
        await saveRecord(id, record);
        return playbackResponse(record.cache);
      } catch (err) {
        if (err.status === 401) { record.tokens = null; record.cache = null; await saveRecord(id, record); }
        if (err.status === 429) { record.retryAt = now() + err.retryAfter * 1000; await saveRecord(id, record); }
        throw err;
      }
    } finally {
      if (gate.acquired) await kv('EVAL', "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", 1, prefix + 'lock:' + id, lock);
    }
  }
  return async req => {
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || url.pathname.split('/').pop();
    try {
      const missing = required.filter(k => !env[k]);
      if (!missing.includes('APP_SECRET') && !/^[a-f0-9]{64}$/i.test(env.APP_SECRET)) missing.push('APP_SECRET (ต้องเป็น hex 64 ตัว)');
      if (!missing.includes('APP_URL') && !/^https:\/\/[^/]+$/.test(origin)) missing.push('APP_URL (ต้องเป็น HTTPS origin)');
      if (missing.length) {
        if (action === 'status') return json({ configured: false, missing });
        throw new Problem(503, 'กรุณาตั้งค่า Environment Variables บน Vercel ให้ครบ');
      }
      const postActions = ['rotate', 'disconnect', 'logout', 'settings', 'youtube-connect', 'youtube-disconnect'];
      if (req.method !== (postActions.includes(action) || action === 'youtube-update' ? 'POST' : 'GET')) return json({ error: 'Method not allowed' }, 405);
      if (postActions.includes(action) && req.headers.get('origin') !== origin) throw new Problem(403, 'Origin ไม่ถูกต้อง');
      if (action === 'status') {
        const id = member(req);
        if (!id) return json({ configured: true, authenticated: false });
        const [record, youtube] = await Promise.all([getRecord(id), getYoutubeRecord(id)]);
        return json({ configured: true, authenticated: true, connected: Boolean(record?.tokens),
          widgetKey: record?.widgetKey || null, name: record?.name || '',
          settings: record?.settings || { theme: 'dark', hidePaused: true },
          needsReconnect: Boolean(record && !record.tokens), youtubeConnected: Boolean(youtube?.writerKey),
          youtubeWidgetKey: youtube?.widgetKey || null });
      }
      if (action === 'login') {
        const state = random(), verifier = random();
        await kv('SET', prefix + 'oauth:' + state, verifier, 'EX', 600);
        const params = new URLSearchParams({
          client_id: env.SPOTIFY_CLIENT_ID, response_type: 'code',
          redirect_uri: origin + '/api/callback', scope: 'user-read-currently-playing user-read-private',
          state, code_challenge_method: 'S256',
          code_challenge: createHash('sha256').update(verifier).digest('base64url')
        });
        return redirect('https://accounts.spotify.com/authorize?' + params,
          cookie('__Host_mi_oauth', seal({ state, exp: now() + 600000 }, env.APP_SECRET), 600));
      }
      if (action === 'callback') {
        let flow;
        try { flow = unseal(cookies(req).__Host_mi_oauth, env.APP_SECRET); } catch {}
        if (!flow || flow.exp < now() || !same(flow.state, url.searchParams.get('state'))) throw new Problem(400, 'การเข้าสู่ระบบหมดอายุ กรุณาเริ่มใหม่');
        const verifier = await kv('GETDEL', prefix + 'oauth:' + flow.state);
        if (!verifier) throw new Problem(400, 'ลิงก์เข้าสู่ระบบถูกใช้แล้ว กรุณาเริ่มใหม่');
        if (url.searchParams.has('error')) return redirect(origin + '/?auth=cancelled', cookie('__Host_mi_oauth', '', 0));
        if (!url.searchParams.get('code')) throw new Problem(400, 'ไม่มีรหัสอนุญาตจาก Spotify');
        const tokens = await tokenRequest({ grant_type: 'authorization_code', code: url.searchParams.get('code'),
          code_verifier: verifier, redirect_uri: origin + '/api/callback' });
        const profileRes = await network('https://api.spotify.com/v1/me', { headers: { Authorization: 'Bearer ' + tokens.access_token } });
        if (!profileRes.ok) throw new Problem(502, 'อ่านบัญชี Spotify ไม่สำเร็จ');
        const profile = await profileRes.json();
        if (typeof profile.id !== 'string' || !profile.id) throw new Problem(502, 'Spotify ไม่ส่งรหัสบัญชีมา');
        // Identity comes only from Spotify /me, never a client-supplied account ID.
        const id = createHash('sha256').update(profile.id).digest('hex');
        await withLock(id, async () => {
          const previous = await getRecord(id);
          await saveRecord(id, { widgetKey: previous?.widgetKey || widgetKey(id), name: profile.display_name || profile.id,
            settings: previous?.settings || { theme: 'dark', hidePaused: true },
            tokens: { access_token: tokens.access_token, refresh_token: tokens.refresh_token,
              expiresAt: now() + tokens.expires_in * 1000 }, cache: null, retryAt: 0 });
        });
        return redirect(origin + '/', cookie('__Host_mi_session',
          seal({ kind: 'member', id, exp: now() + 7 * 86400000 }, env.APP_SECRET), 7 * 86400));
      }
      if (action === 'playing') return await playback(req);
      if (action === 'youtube-playing') {
        const key = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
        let link;
        try { if (key.length < 1024) link = unseal(key, env.APP_SECRET); } catch {}
        if (link?.kind !== 'youtube-widget' || !/^[a-f0-9]{64}$/.test(link.id)) throw new Problem(401, 'YouTube Music widget link is invalid');
        const youtube = await getYoutubeRecord(link.id);
        if (!youtube || !same(key, youtube.widgetKey)) throw new Problem(401, 'YouTube Music widget link is revoked');
        const snapshot = youtube.snapshot;
        if (!snapshot || (snapshot.playing && now() - snapshot.fetchedAt > 20000)) return json({ playing: false, track: null, fetchedAt: now(), nextPollMs: 2000 });
        return json({ ...snapshot, ageMs: Math.max(0, now() - snapshot.fetchedAt), nextPollMs: 2000 });
      }
      if (action === 'youtube-update') {
        const key = (req.headers.get('authorization') || '').replace(/^Bearer /, '');
        let link;
        try { if (key.length < 1024) link = unseal(key, env.APP_SECRET); } catch {}
        if (link?.kind !== 'youtube-writer' || !/^[a-f0-9]{64}$/.test(link.id)) throw new Problem(401, 'YouTube Music extension key is invalid');
        const raw = await req.text();
        if (raw.length > 8192) throw new Problem(413, 'YouTube Music status is too large');
        let body;
        try { body = JSON.parse(raw); } catch { throw new Problem(400, 'YouTube Music status is invalid'); }
        const youtube = await getYoutubeRecord(link.id);
        if (!youtube || !same(key, youtube.writerKey)) throw new Problem(401, 'YouTube Music extension key was rotated');
        youtube.snapshot = normalizeYoutubeState(body);
        await saveYoutubeRecord(link.id, youtube);
        return json({ ok: true, receivedAt: youtube.snapshot.fetchedAt });
      }
      const id = needMember(req);
      if (action === 'youtube-connect') {
        return await withLock(id, async () => {
          const previous = await getYoutubeRecord(id);
          const youtube = { writerKey: youtubeWriterKey(id), widgetKey: previous?.widgetKey || youtubeWidgetKey(id), snapshot: previous?.snapshot || null };
          await saveYoutubeRecord(id, youtube);
          return json({ writerKey: youtube.writerKey, widgetKey: youtube.widgetKey });
        });
      }
      if (action === 'youtube-disconnect') {
        await kv('DEL', youtubeRecordKey(id));
        return json({ ok: true });
      }
      if (action === 'logout') return json({ ok: true }, 200, { 'Set-Cookie': cookie('__Host_mi_session', '', 0) });
      if (action === 'rotate' || action === 'disconnect' || action === 'settings') return await withLock(id, async () => {
        const record = await getRecord(id);
        if (action === 'disconnect') {
          await kv('DEL', prefix + 'account:' + id);
          return json({ ok: true });
        }
        if (!record) throw new Problem(400, 'กรุณาเชื่อม Spotify ก่อน');
        if (action === 'settings') {
          let settings;
          try {
            const body = await req.text();
            if (body.length > 1024) throw Error();
            settings = JSON.parse(body);
          } catch { throw new Problem(400, 'รูปแบบการตั้งค่าไม่ถูกต้อง'); }
          if (!settings || !['dark', 'light', 'glass', 'vinyl', 'vinyl-card'].includes(settings.theme) || typeof settings.hidePaused !== 'boolean') {
            throw new Problem(400, 'ค่าการตั้งค่าไม่ถูกต้อง');
          }
          record.settings = { theme: settings.theme, hidePaused: settings.hidePaused };
          await saveRecord(id, record);
          return json({ settings: record.settings });
        }
        record.widgetKey = widgetKey(id);
        await saveRecord(id, record);
        return json({ widgetKey: record.widgetKey });
      });
      return json({ error: 'Not found' }, 404);
    } catch (err) {
      // Log only safe diagnostics so OAuth failures can be investigated without exposing
      // authorization codes, state values, cookies, tokens, or request URLs.
      if (req.method === 'GET' && ['login', 'callback'].includes(action)) {
        console.error('[miusic-oauth-error]', JSON.stringify({
          action,
          status: Number.isInteger(err?.status) ? err.status : 503,
          upstreamStatus: Number.isInteger(err?.upstreamStatus) ? err.upstreamStatus : undefined,
          upstreamMessage: typeof err?.upstreamMessage === 'string' ? err.upstreamMessage : undefined,
          error: err?.name || 'Error',
          message: err instanceof Problem ? err.message : 'Unexpected OAuth handler failure'
        }));
      }
      // Browser navigation must return to a readable page; API consumers still receive JSON.
      // Never include OAuth codes, state, provider messages or tokens in the redirect.
      if (req.method === 'GET' && ['login', 'callback'].includes(action)) {
        const reason = action === 'callback' && [400, 401].includes(err.status) ? 'expired' : 'unavailable';
        return redirect('/?auth=' + reason, cookie('__Host_mi_oauth', '', 0));
      }
      return json({ error: err instanceof Problem ? err.message : 'บริการไม่พร้อมใช้งาน กรุณาลองอีกครั้ง' },
        err.status || 503, err.retryAfter ? { 'Retry-After': String(err.retryAfter) } : {});
    }
  };
}

