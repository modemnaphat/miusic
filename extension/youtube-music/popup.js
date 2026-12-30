const $ = id => document.getElementById(id);
chrome.storage.local.get(['writerKey', 'bridgeStatus'], data => {
  if (!data.writerKey) $('status').textContent = 'วาง extension key ในหน้าตั้งค่า';
  else if (data.bridgeStatus) $('status').textContent = data.bridgeStatus.message;
  else $('status').textContent = 'พร้อมใช้งาน เปิด music.youtube.com แล้วเล่นเพลงได้เลย';
});
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
