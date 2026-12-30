const DEFAULT_API = 'https://miusic.vercel.app';
let pending = null;
let flushing = false;

async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (pending) {
      const state = pending;
      pending = null;
      const { writerKey = '' } = await chrome.storage.local.get(['writerKey']);
      if (!writerKey) {
        await chrome.storage.local.set({ bridgeStatus: { ok: false, message: 'Add the extension key in Options.', at: Date.now() } });
        continue;
      }
      try {
        const response = await fetch(DEFAULT_API + '/api/youtube-update', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + writerKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(state),
          signal: AbortSignal.timeout(8000),
          credentials: 'omit'
        });
        if (!response.ok) throw new Error('Server returned ' + response.status);
        await chrome.storage.local.set({ bridgeStatus: { ok: true, message: 'Connected', at: Date.now() } });
      } catch (error) {
        await chrome.storage.local.set({ bridgeStatus: { ok: false, message: error.message || 'Could not reach miusic.', at: Date.now() } });
      }
    }
  } finally {
    flushing = false;
    if (pending) void flush();
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'miusic-youtube-state' || !message.state) return false;
  pending = message.state;
  void flush();
  sendResponse({ queued: true });
  return false;
});
