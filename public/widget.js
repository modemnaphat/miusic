const params = new URLSearchParams(location.search);
const demo = params.get('demo') === '1';
if (params.get('scale') === '2') document.body.classList.add('render-2x');
const key = new URLSearchParams(location.hash.slice(1)).get('key');
// A rotated URL changes only the fragment, so the browser keeps this document.
// Reload on key changes to discard old requests/timers and read the new credential.
window.addEventListener('hashchange', () => {
  const nextKey = new URLSearchParams(location.hash.slice(1)).get('key');
  if (nextKey !== key) location.reload();
});
const hidePaused = params.get('hidePaused') !== '0';
const $ = id => document.getElementById(id);
const theme = params.get('theme');
if (['vinyl', 'vinyl-card'].includes(theme)) document.body.classList.add('vinyl-mode');
if (['light', 'glass', 'vinyl-card'].includes(theme)) document.body.classList.add(theme);
const POLL_MS = 2000;
const STALE_MS = 15000;
let current = null, receivedAt = 0, staleTimer;
const time = ms => { const seconds = Math.max(0, Math.floor(ms / 1000)); return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'); };
function hide() {
  $('card').classList.remove('is-playing');
  clearTimeout(staleTimer);
  current = null;
  $('card').classList.add('hidden');
}
function placeholder() {
  $('card').classList.remove('is-playing');
  clearTimeout(staleTimer);
  if (hidePaused) { hide(); return; }
  current = null;
  $('cover').hidden = true;
  $('cover').removeAttribute('src');
  $('fallback').hidden = false;
  $('title').textContent = 'Not playing';
  $('artist').textContent = 'Play something on Spotify';
  $('state').textContent = 'READY';
  $('spotify').href = 'https://open.spotify.com/';
  $('elapsed').textContent = '0:00';
  $('duration').textContent = '0:00';
  $('progress').style.width = '0%';
  $('card').classList.remove('hidden');
  measure();
}
let measuredTitle = '', measuredWidth = -1, titleAnimation;
function measure() {
  const span = $('title'), box = span.parentElement;
  // Polling the same song must not restart its scrolling animation.
  if (measuredTitle === span.textContent && measuredWidth === box.clientWidth) return;
  measuredTitle = span.textContent;
  measuredWidth = box.clientWidth;
  titleAnimation?.cancel();
  box.classList.remove('long');
  const overflow = span.scrollWidth - box.clientWidth;
  if (overflow > 0) {
    box.style.setProperty('--scroll-distance', '-' + overflow + 'px');
    const baseMs = Math.max(10, overflow / 25 + 4) * 1000;
    const duration = baseMs + 250;
    // Keep the original start hold and travel time; add 250 ms only at the end.
    titleAnimation = span.animate([
      { transform: 'translateX(0)', offset: 0 },
      { transform: 'translateX(0)', offset: baseMs * .15 / duration },
      { transform: 'translateX(-' + overflow + 'px)', offset: baseMs * .75 / duration },
      { transform: 'translateX(-' + overflow + 'px)', offset: 1 }
    ], { duration, iterations: Infinity, easing: 'linear' });
    box.classList.add('long');
  }
}
function render(data) {
  // Empty results can occur between tracks. Keep the last good frame only until its deadline.
  if (!data.track) {
    if (!current?.track) placeholder();
    return;
  }
  if (hidePaused && !data.playing) { hide(); return; }
  clearTimeout(staleTimer);
  current = data;
  if (data.playing) $('card').classList.add('is-playing');
  else $('card').classList.remove('is-playing');
  receivedAt = performance.now();
  const track = data.track;
  $('title').textContent = track.title;
  $('artist').textContent = track.artist;
  $('state').textContent = demo ? 'DEMO · NOW PLAYING' : data.playing ? 'NOW PLAYING' : 'Paused';
  $('spotify').href = /^https:\/\/open\.spotify\.com\//.test(track.url) ? track.url : 'https://open.spotify.com/';
  $('cover').hidden = true; $('fallback').hidden = false;
  if (track.image && /^https:\/\//.test(track.image)) {
    if ($('cover').getAttribute('src') !== track.image) $('cover').src = track.image;
    else if ($('cover').complete && $('cover').naturalWidth) { $('cover').hidden = false; $('fallback').hidden = true; }
  } else { $('cover').removeAttribute('src'); }
  $('duration').textContent = time(data.duration);
  $('card').classList.remove('hidden');
  measure();
  tick();
  if (!demo) staleTimer = setTimeout(placeholder, STALE_MS);
}
$('cover').addEventListener('load', () => {
  if (!current?.track?.image || $('cover').getAttribute('src') !== current.track.image) return;
  $('cover').hidden = false; $('fallback').hidden = true;
});
$('cover').addEventListener('error', () => { $('cover').hidden = true; $('fallback').hidden = false; });
window.addEventListener('resize', measure);
function tick() {
  if (!current?.track) return;
  const age = current.playing ? performance.now() - receivedAt + (current.ageMs || 0) : 0;
  const progress = Math.min(current.duration, Math.max(0, (current.progress || 0) + age));
  $('elapsed').textContent = time(progress);
  $('progress').style.width = (current.duration ? progress / current.duration * 100 : 0) + '%';
}
let failures = 0;
const retryDelay = (res, fallback) => {
  const seconds = Number(res.headers.get('retry-after'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.max(1000, seconds * 1000) : fallback;
};
async function poll() {
  if (!key) { hide(); return; }
  let delay = POLL_MS;
  try {
    const res = await fetch('/api/playing', { headers: { Authorization: 'Bearer ' + key }, cache: 'no-store', signal: AbortSignal.timeout(12000) });
    if (res.status === 429) {
      delay = retryDelay(res, 30000);
    } else if (res.status === 503) {
      // A concurrent preview may hold the account lock. Honor its short retry.
      delay = retryDelay(res, 3000);
    } else if (!res.ok) {
      if (res.status === 401 || res.status === 403) { hide(); delay = 60000; }
      else { failures++; delay = Math.min(30000, 1000 * Math.pow(2, Math.min(failures, 5))); }
    } else {
      const data = await res.json();
      const next = Number(data.nextPollMs);
      delay = Number.isFinite(next) && next > 0
        ? Math.max(250, Math.min(POLL_MS, next)) : data.track ? POLL_MS : 1000;
      render(data); failures = 0;
    }
  } catch {
    // Don't blank a healthy frame for a brief network interruption.
    failures++; delay = Math.min(30000, 1000 * Math.pow(2, Math.min(failures, 5)));
  }
  setTimeout(poll, delay);
}
setInterval(tick, 500);
if (demo) render({ playing: true, progress: 48000, duration: 218000, track: {
  title: 'เพลงโปรดของคุณ', artist: 'ชื่อศิลปิน · ตัวอย่างวิดเจ็ต', image: '', url: ''
} });
else poll();
