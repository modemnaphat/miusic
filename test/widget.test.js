import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/widget.js', import.meta.url), 'utf8');
const song = (title = 'Song A', extra = {}) => ({ playing: true, progress: 10000, duration: 180000,
  ageMs: 0, nextPollMs: 2000, track: { title, artist: 'Artist', image: '', url: '' }, ...extra });
async function widget(initial, hidePaused = false) {
  let clock = 0, counter = 0;
  const timers = new Map(), elements = new Map(), replies = [initial], listeners = new Map();
  let reloads = 0;
  const element = () => {
    const classes = new Set();
    return { hidden: false, textContent: '', clientWidth: 400, scrollWidth: 100, style: { setProperty() {} },
      classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
      addEventListener() {}, getAttribute(name) { return this[name]; }, removeAttribute(name) { delete this[name]; } };
  };
  const get = id => { if (!elements.has(id)) { const e = element(); e.parentElement = element(); elements.set(id, e); } return elements.get(id); };
  get('card').classList.add('hidden');
  const context = vm.createContext({
    URLSearchParams, AbortSignal, console,
    location: { search: '?hidePaused=' + Number(hidePaused), hash: '#key=test-only', reload() { reloads++; } },
    performance: { now: () => clock },
    document: { getElementById: get, body: element() }, window: { addEventListener(name, fn) { listeners.set(name, fn); } },
    setTimeout(fn, ms) { const id = ++counter; timers.set(id, { fn, ms, due: clock + ms }); return id; },
    clearTimeout(id) { timers.delete(id); }, setInterval() {},
    fetch: async () => {
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      if (typeof reply === 'function') return reply();
      if (!reply) throw Error('No mocked reply');
      return Response.json(reply.data || {}, { status: reply.status || 200, headers: reply.headers || {} });
    }
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  vm.runInContext(source, context, { filename: 'public/widget.js' });
  await flush();
  const pendingPoll = () => [...timers.entries()].find(([, t]) => t.fn.name === 'poll');
  return {
    get, context, changeHash(hash) { context.location.hash = hash; listeners.get('hashchange')?.(); }, reloads: () => reloads, visible: () => !get('card').classList.contains('hidden'),
    delay: () => pendingPoll()?.[1].ms,
    async poll(reply) {
      const [id, timer] = pendingPoll(); timers.delete(id); clock = timer.due;
      replies.push(reply); await timer.fn(); await flush();
    },
    async advance(ms) {
      clock += ms;
      for (const [id, timer] of timers) {
        if (timer.fn.name !== 'poll' && timer.due <= clock) { timers.delete(id); timer.fn(); }
      }
      await flush();
    }
  };
}
test('normal playback polls within two seconds', async () => {
  const w = await widget({ data: song() });
  assert.equal(w.delay(), 2000);
});
test('transient lock contention keeps the card and honors three-second retry', async () => {
  const w = await widget({ data: song() });
  await w.poll({ status: 503, headers: { 'Retry-After': '3' } });
  assert.equal(w.visible(), true);
  assert.equal(w.delay(), 3000);
  await w.poll({ data: song('Song B') });
  assert.equal(w.get('title').textContent, 'Song B');
});
test('temporary empty Spotify response keeps the card and retries promptly', async () => {
  const w = await widget({ data: song() });
  await w.poll({ data: { track: null, playing: false, nextPollMs: 1000 } });
  assert.equal(w.visible(), true);
  assert.equal(w.delay(), 1000);
  await w.poll({ data: song('Song B') });
  assert.equal(w.get('title').textContent, 'Song B');
});
test('persistent missing playback becomes a placeholder instead of showing an old song forever', async () => {
  const w = await widget({ data: song() });
  await w.poll({ data: { track: null, playing: false } });
  await w.advance(15000);
  assert.equal(w.visible(), true);
  assert.equal(w.get('title').textContent, 'Not playing');
  assert.equal(w.get('artist').textContent, 'Play something on Spotify');
});
test('revoked credentials hide immediately', async () => {
  const w = await widget({ data: song() });
  await w.poll({ status: 401 });
  assert.equal(w.visible(), false);
});
test('rate limits retain bounded display and respect Retry-After', async () => {
  const w = await widget({ data: song() });
  await w.poll({ status: 429, headers: { 'Retry-After': '40' } });
  assert.equal(w.delay(), 40000);
  assert.equal(w.visible(), true);
  await w.advance(15000);
  assert.equal(w.visible(), true);
  assert.equal(w.get('title').textContent, 'Not playing');
  assert.equal(w.get('artist').textContent, 'Play something on Spotify');
});
test('explicit pause obeys hidePaused; disabling it shows the paused song', async () => {
  const hidden = await widget({ data: song('Song A', { playing: false }) }, true);
  assert.equal(hidden.visible(), false);
  const visible = await widget({ data: song('Song A', { playing: false }) });
  assert.equal(visible.visible(), true);
  assert.equal(visible.get('state').textContent, 'Paused');
  assert.equal(visible.get('title').textContent, 'Song A');
});
test('cached response schedules next fetch at cache expiry', async () => {
  const w = await widget({ data: song('Song A', { nextPollMs: 750, ageMs: 1250 }) });
  assert.equal(w.delay(), 750);
});
test('network failures retain the card briefly and recover without a long initial backoff', async () => {
  const w = await widget({ data: song() });
  await w.poll(new Error('Network unavailable'));
  assert.equal(w.visible(), true);
  assert.ok(w.delay() <= 5000);
  await w.poll({ data: song('Song B') });
  assert.equal(w.get('title').textContent, 'Song B');
});

test('no music on first load shows placeholder art and cleared times', async () => {
  const w = await widget({ data: { track: null, playing: false } });
  assert.equal(w.visible(), true);
  assert.equal(w.get('title').textContent, 'Not playing');
  assert.equal(w.get('artist').textContent, 'Play something on Spotify');
  assert.equal(w.get('cover').hidden, true);
  assert.equal(w.get('fallback').hidden, false);
  assert.equal(w.get('elapsed').textContent, '0:00');
  assert.equal(w.get('duration').textContent, '0:00');
  assert.equal(w.get('progress').style.width, '0%');
  await w.poll({ data: song('Back to music') });
  assert.equal(w.get('title').textContent, 'Back to music');
});
test('pause preserves artwork and freezes progress; resume advances again', async () => {
  const track = { title: 'Real song', artist: 'Real artist', image: 'https://i.scdn.co/cover', url: '' };
  const w = await widget({ data: song('Real song', { track }) });
  w.get('cover').complete = true;
  w.get('cover').naturalWidth = 300;
  await w.poll({ data: song('Real song', { track, playing: false, ageMs: 4000 }) });
  assert.equal(w.get('cover').getAttribute('src'), track.image);
  assert.equal(w.get('cover').hidden, false);
  assert.equal(w.get('fallback').hidden, true);
  assert.equal(w.get('title').textContent, 'Real song');
  assert.equal(w.get('artist').textContent, 'Real artist');
  assert.equal(w.get('state').textContent, 'Paused');
  assert.equal(w.get('elapsed').textContent, '0:10');
  await w.advance(3000);
  vm.runInContext('tick()', w.context);
  assert.equal(w.get('elapsed').textContent, '0:10');
  await w.poll({ data: song('Real song', { track }) });
  await w.advance(2000);
  vm.runInContext('tick()', w.context);
  assert.equal(w.get('elapsed').textContent, '0:12');
  assert.equal(w.get('state').textContent, 'NOW PLAYING');
  assert.equal(w.get('title').textContent, 'Real song');
  assert.equal(w.get('cover').getAttribute('src'), track.image);
});
test('hidePaused still hides empty playback and stale frames', async () => {
  const empty = await widget({ data: { track: null, playing: false } }, true);
  assert.equal(empty.visible(), false);
  const w = await widget({ data: song() }, true);
  await w.poll({ data: { track: null, playing: false } });
  await w.advance(15000);
  assert.equal(w.visible(), false);
});
test('credential revocation clears stale timer so placeholder cannot reappear', async () => {
  const w = await widget({ data: song() });
  await w.poll({ status: 401 });
  await w.advance(15000);
  assert.equal(w.visible(), false);
});

test('slow responses never start overlapping polls', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const w = await widget(() => pending);
  assert.equal(w.delay(), undefined);
  await w.advance(10000);
  assert.equal(w.delay(), undefined);
  resolve(Response.json(song()));
  await new Promise(done => setImmediate(done));
  assert.equal(w.delay(), 2000);
  assert.equal(w.visible(), true);
});

test('changing only the widget key restarts the document instead of polling with the revoked key', async () => {
  const w = await widget({ data: song() });
  w.changeHash('#key=test-only');
  assert.equal(w.reloads(), 0);
  w.changeHash('#key=replacement');
  assert.equal(w.reloads(), 1);
});

test('record spins only during playback and stops for pause, idle and revoked access', async () => {
  const w = await widget({ data: song() });
  const spinning = () => w.get('card').classList.contains('is-playing');
  assert.equal(spinning(), true);
  await w.poll({ data: song('Song A', { playing: false }) });
  assert.equal(spinning(), false);
  await w.poll({ data: song() });
  assert.equal(spinning(), true);
  await w.advance(15000);
  assert.equal(spinning(), false);
  await w.poll({ data: song() });
  assert.equal(spinning(), true);
  await w.poll({ status: 401 });
  assert.equal(spinning(), false);
});
