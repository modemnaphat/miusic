const DEFAULT_API = 'https://miusic.vercel.app';
let pending = null;
let flushing = false;
let activeTabId = null;
const tabStates = new Map();

chrome.tabs.query({ active: true, lastFocusedWindow: true }, tabs => {
  if (activeTabId === null) activeTabId = tabs[0]?.id ?? null;
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  activeTabId = tabId;
  const state = tabStates.get(tabId);
  if (state) enqueue(tabId, state);
});

chrome.tabs.onRemoved.addListener(tabId => tabStates.delete(tabId));

function enqueue(tabId, state) {
  pending = { tabId, state };
  void flush();
}

async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (pending) {
      const job = pending;
      pending = null;
      const state = job.state;
      // A newer video arrived while metadata was resolving. Skip posting the
      // old transition so the widget never combines a stale title and cover.
      if (job.tabId !== activeTabId || (pending && pending.tabId !== job.tabId) ||
          (pending?.state?.track?.id && pending.state.track.id !== state.track?.id)) continue;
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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== 'miusic-youtube-state' || !message.state) return false;
  const tabId = sender.tab?.id;
  if (Number.isInteger(tabId)) {
    tabStates.set(tabId, message.state);
    if (sender.tab.active === true) activeTabId = tabId;
    if (tabId === activeTabId) enqueue(tabId, message.state);
  }
  sendResponse({ queued: true });
  return false;
});
