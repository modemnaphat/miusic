const $ = id => document.getElementById(id);
let widgetKey = null;
let youtubeWidgetKey = null;
let authenticated = false;
let saveQueue = Promise.resolve();
function message(text, error = false) { $('message').textContent = text; $('message').classList.toggle('error', error); }
function widgetUrl(demo = false, highResolution = false, provider = $('source').value) {
  const url = new URL('/widget.html', location.origin);
  url.searchParams.set('theme', $('theme').value);
  if (provider === 'ytmusic') url.searchParams.set('provider', 'ytmusic');
  if (highResolution) url.searchParams.set('scale', '2');
  url.searchParams.set('hidePaused', $('hide-paused').checked ? '1' : '0');
  if (demo) url.searchParams.set('demo', '1');
  else {
    const key = provider === 'ytmusic' ? youtubeWidgetKey : widgetKey;
    if (key) url.hash = new URLSearchParams({ key }).toString();
  }
  return url.href;
}
function render() {
  const provider = $('source').value;
  const selectedKey = provider === 'ytmusic' ? youtubeWidgetKey : widgetKey;
  const demo = $('demo').checked || !selectedKey;
  $('preview').src = widgetUrl(demo);
  $('preview-label').textContent = demo ? 'Demo preview' : provider === 'ytmusic' ? 'YouTube · YouTube Music · OBS' : 'Spotify · OBS';
  $('widget-url').value = selectedKey ? widgetUrl(false, true) : '';
  $('copy').disabled = !selectedKey;
}
async function api(action, method = 'GET', body) {
  const response = await fetch('/api/' + action, { method, cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'ทำรายการไม่สำเร็จ');
  return data;
}
async function load() {
  try {
    const data = await api('status');
    authenticated = Boolean(data.authenticated);
    $('theme').value = data.settings?.theme || 'dark';
    $('hide-paused').checked = data.settings?.hidePaused ?? true;
    $('setup').hidden = data.configured;
    $('missing').replaceChildren(...(data.missing || []).map(name => {
      const li = document.createElement('li'); li.textContent = name; return li;
    }));
    $('connect').hidden = !data.configured;
    $('connect').textContent = data.connected ? 'เชื่อม Spotify อีกครั้ง' : 'เชื่อมบัญชี Spotify';
    $('disconnect').hidden = !data.connected;
    $('logout').hidden = !data.authenticated;
    $('rotate').hidden = !data.widgetKey;
    $('connection').textContent = !data.configured ? 'เว็บพร้อมแล้ว รอตั้งค่าการเชื่อมต่อ'
      : data.connected ? 'เชื่อมต่อแล้ว · ' + data.name
      : data.needsReconnect ? 'สิทธิ์หมดอายุ กรุณาเชื่อมบัญชีอีกครั้ง' : 'เข้าสู่ระบบด้วย Spotify ของคุณเพื่อเริ่มใช้งาน';
    widgetKey = data.widgetKey || null;
    youtubeWidgetKey = data.youtubeWidgetKey || null;
    $('youtube-panel').hidden = !data.authenticated;
    $('youtube-connection').textContent = data.youtubeConnected ? 'YouTube / YouTube Music extension is connected to this account.' : 'Create an extension key, then paste it into the YouTube bridge extension options.';
    $('youtube-connect').textContent = data.youtubeConnected ? 'Rotate extension key' : 'Create extension key';
    $('youtube-disconnect').hidden = !data.youtubeConnected;
    $('youtube-key-panel').hidden = true;
    if (data.connected) $('demo').checked = false;
    render();
  } catch (error) { $('connection').textContent = 'ตรวจสอบสถานะไม่สำเร็จ ลองโหลดหน้าใหม่'; message(error.message, true); }
}
$('demo').addEventListener('change', render);
$('source').addEventListener('change', render);
['theme', 'hide-paused'].forEach(id => $(id).addEventListener('change', () => {
  render();
  if (!authenticated || !widgetKey) return;
  const settings = { theme: $('theme').value, hidePaused: $('hide-paused').checked };
  saveQueue = saveQueue.then(async () => {
    try {
      await api('settings', 'POST', settings);
      message('บันทึกธีมแล้ว หากเปลี่ยนรูปแบบ ให้นำ URL ใหม่ไปวางใน OBS');
    } catch (error) { message('บันทึกการตั้งค่าไม่สำเร็จ: ' + error.message, true); }
  });
}));
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(widgetUrl(false, true)); message('คัดลอกแล้ว นำไปวางใน Browser Source ของ OBS ได้เลย'); }
  catch { $('widget-url').select(); message('คัดลอกอัตโนมัติไม่ได้ กด Ctrl+C จากช่อง URL ได้เลย'); }
});
$('youtube-connect').addEventListener('click', async () => {
  if (!$('youtube-disconnect').hidden && !confirm('Rotate the extension key? The current extension key will stop working.')) return;
  const button = $('youtube-connect'); button.disabled = true;
  try {
    const data = await api('youtube-connect', 'POST');
    youtubeWidgetKey = data.widgetKey;
    $('youtube-writer-key').value = data.writerKey;
    $('youtube-key-panel').hidden = false;
    $('youtube-disconnect').hidden = false;
    $('youtube-connection').textContent = 'Key created. Paste it into the YouTube bridge extension options.';
    button.textContent = 'ออกคีย์ extension ใหม่';
    render();
    message('สร้างคีย์ extension แล้ว คีย์เดิมถูกยกเลิกแล้ว');
  } catch (error) { message(error.message, true); }
  finally { button.disabled = false; }
});
$('youtube-copy-key').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('youtube-writer-key').value); message('คัดลอกคีย์ extension แล้ว'); }
  catch { $('youtube-writer-key').select(); message('กด Ctrl+C เพื่อคัดลอกคีย์ extension'); }
});
$('youtube-disconnect').addEventListener('click', async () => {
  if (!confirm('Disconnect YouTube Music and revoke its extension and OBS keys?')) return;
  try {
    await api('youtube-disconnect', 'POST');
    youtubeWidgetKey = null;
    $('youtube-writer-key').value = '';
    $('youtube-key-panel').hidden = true;
    $('youtube-disconnect').hidden = true;
    $('youtube-connection').textContent = 'YouTube Music is disconnected.';
    render(); message('ยกเลิกคีย์ YouTube Music แล้ว');
  } catch (error) { message(error.message, true); }
});
async function action(name, notice) {
  const button = $(name); button.disabled = true;
  try { await api(name, 'POST'); await load(); message(notice); }
  catch (error) { message(error.message, true); }
  finally { button.disabled = false; }
}
$('rotate').addEventListener('click', () => {
  if (confirm('สร้างลิงก์ใหม่? ลิงก์เก่าใน OBS จะหยุดใช้งานทันที')) action('rotate', 'สร้างลิงก์ใหม่แล้ว คัดลอกไปแทนลิงก์เดิมใน OBS');
});
$('disconnect').addEventListener('click', () => {
  if (confirm('ตัดการเชื่อมต่อและยกเลิกลิงก์ OBS ปัจจุบัน?')) action('disconnect', 'ลบการเชื่อมต่อและลิงก์วิดเจ็ตแล้ว');
});
$('logout').addEventListener('click', () => action('logout', 'ออกจากหน้าตั้งค่าแล้ว วิดเจ็ตใน OBS ยังทำงานต่อ'));
const auth = new URLSearchParams(location.search).get('auth');
if (auth) {
  const messages = {
    cancelled: 'ยกเลิกการเชื่อม Spotify แล้ว กดเชื่อมบัญชีเพื่อเริ่มใหม่ได้',
    expired: 'การเข้าสู่ระบบไม่สมบูรณ์หรือหมดอายุ กรุณาเริ่มเชื่อม Spotify ใหม่จากหน้านี้ หากเปิดจากแอปแชต ให้เปิดหน้าแรกใน Safari หรือ Chrome แล้วเริ่มใหม่ในเบราว์เซอร์เดียวกัน',
    unavailable: 'เชื่อม Spotify ไม่สำเร็จชั่วคราว กรุณาลองอีกครั้ง หากยังไม่ได้ ให้ตรวจการตั้งค่า Spotify และฐานข้อมูล'
  };
  message(messages[auth] || 'เชื่อม Spotify ไม่สำเร็จ กรุณาเริ่มใหม่จากหน้านี้', true);
  history.replaceState(null, '', '/');
}
load();
