const params = new URLSearchParams(location.search);
const demo = params.get('demo') === '1';
const key = new URLSearchParams(location.hash.slice(1)).get('key');
const hidePaused = params.get('hidePaused') !== '0';
const $ = id => document.getElementById(id);
const theme = params.get('theme');
if (['light', 'glass'].includes(theme)) document.body.classList.add(theme);
let current = null, receivedAt = 0, staleTimer;
const time = ms => { const seconds = Math.max(0, Math.floor(ms / 1000)); return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'); };
function hide() { current = null; $('card').classList.add('hidden'); }
function measure() {
  const span = $('title'), box = span.parentElement;
  box.classList.remove('long');
  const overflow = span.scrollWidth - box.clientWidth;
  if (overflow > 0) {
    box.style.setProperty('--scroll-distance', '-' + (overflow + 36) + 'px');
    box.style.setProperty('--scroll-time', Math.max(12, overflow / 20) + 's');
    box.classList.add('long');
  }
}
function render(data) {
  clearTimeout(staleTimer);
  current = data;
  receivedAt = performance.now();
  if (!data.track || (hidePaused && !data.playing)) { hide(); return; }
  const track = data.track;
  $('title').textContent = track.title;
  $('artist').textContent = track.artist;
  $('state').textContent = demo ? 'DEMO · NOW PLAYING' : data.playing ? 'NOW PLAYING' : 'PAUSED';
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
  if (!demo) staleTimer = setTimeout(hide, 45000);
}
$('cover').addEventListener('load', () => { $('cover').hidden = false; $('fallback').hidden = true; });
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
async function poll() {
  if (!key) { hide(); return; }
  let delay = 15000;
  try {
    const res = await fetch('/api/playing', { headers: { Authorization: 'Bearer ' + key }, cache: 'no-store', signal: AbortSignal.timeout(12000) });
    if (res.status === 429 || res.status === 503) {
      delay = Math.max(15000, (Number(res.headers.get('retry-after')) || 30) * 1000);
      hide();
    } else if (!res.ok) {
      hide(); delay = res.status === 401 || res.status === 403 ? 60000 : 30000;
    } else {
      const data = await res.json();
      // Server supplies cache age so OBS clock differences don't affect progress.
      render(data); failures = 0;
    }
  } catch {
    hide(); failures++; delay = Math.min(60000, 15000 * Math.pow(2, Math.min(failures, 2)));
  }
  setTimeout(poll, delay);
}
setInterval(tick, 500);
if (demo) render({ playing: true, progress: 48000, duration: 218000, track: {
  title: 'เพลงโปรดของคุณ', artist: 'ชื่อศิลปิน · ตัวอย่างวิดเจ็ต', image: '', url: ''
} });
else poll();
