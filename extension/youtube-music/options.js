const $ = id => document.getElementById(id);
chrome.storage.local.get(['writerKey'], data => { $('writer-key').value = data.writerKey || ''; });
$('save').addEventListener('click', async () => {
  const writerKey = $('writer-key').value.trim();
  if (!writerKey) {
    $('status').textContent = 'กรุณาวาง extension key จากหน้า miusic';
    return;
  }
  await chrome.storage.local.set({ writerKey });
  $('status').textContent = 'บันทึกแล้ว เปิด music.youtube.com แล้วเล่นเพลงได้เลย';
});