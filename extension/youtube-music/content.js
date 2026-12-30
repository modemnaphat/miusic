(() => {
  if (window.__miusicYtBridgeLoaded) return;
  window.__miusicYtBridgeLoaded = true;

  let lastVideo = null;
  let lastIdentity = '';
  let lastPlaying = null;
  let lastSentAt = 0;
  let lastProgress = 0;
  let observedBar = null;
  const barObserver = new MutationObserver(() => send(readState()));

  function first(selectors) {
    for (const selector of selectors) {
      const value = document.querySelector(selector);
      if (value) return value;
    }
    return null;
  }
  function textOf(selectors) {
    const element = first(selectors);
    return (element?.innerText || element?.textContent || '').replace(/\s+/g, ' ').trim();
  }
  function currentVideo() {
    return document.querySelector('video.html5-main-video') || document.querySelector('ytmusic-player video') || document.querySelector('video');
  }
  function readState() {
    const video = currentVideo();
    const title = textOf(['ytmusic-player-bar .title', 'ytmusic-player-bar #title', 'ytmusic-player-bar [slot="title"]']) ||
      (video ? (document.title || '').replace(/\s+-\s+YouTube Music\s*$/, '').trim() : '');
    const artist = textOf(['ytmusic-player-bar .subtitle', 'ytmusic-player-bar .byline', 'ytmusic-player-bar #byline', 'ytmusic-player-bar [slot="subtitle"]']);
    const imageElement = first(['ytmusic-player-bar #song-image img', 'ytmusic-player-bar img.image', 'ytmusic-player-bar img']);
    const image = imageElement?.currentSrc || imageElement?.src || '';
    const videoId = new URL(location.href).searchParams.get('v') || '';
    const id = videoId || title;
    const duration = Number.isFinite(video?.duration) ? Math.round(video.duration * 1000) : 0;
    const progress = Number.isFinite(video?.currentTime) ? Math.round(video.currentTime * 1000) : 0;
    const playing = Boolean(video && !video.paused && !video.ended);
    const trackUrl = videoId ? 'https://music.youtube.com/watch?v=' + encodeURIComponent(videoId) : '';
    const track = title ? { id, title, artist, image, url: trackUrl } : null;
    return { playing, progress, duration, track };
  }
  function send(state, force = false) {
    const identity = state.track ? [state.track.id, state.track.title, state.track.artist, state.track.image].join('|') : '';
    const changed = identity !== lastIdentity || state.playing !== lastPlaying;
    const heartbeat = state.track && Date.now() - lastSentAt >= 10000;
    const seeked = state.playing && Math.abs(state.progress - lastProgress) > 2500 && Date.now() - lastSentAt > 1500;
    if (!force && !changed && !heartbeat && !seeked) return;
    lastIdentity = identity;
    lastPlaying = state.playing;
    lastProgress = state.progress;
    lastSentAt = Date.now();
    chrome.runtime.sendMessage({ type: 'miusic-youtube-state', state }).catch(() => {});
  }
  function bindVideo() {
    const playerBar = document.querySelector('ytmusic-player-bar');
    if (playerBar && playerBar !== observedBar) {
      observedBar = playerBar;
      barObserver.disconnect();
      barObserver.observe(playerBar, { childList: true, subtree: true, characterData: true });
    }
    const video = currentVideo();
    if (!video || video === lastVideo) return;
    lastVideo = video;
    for (const event of ['play', 'playing', 'pause', 'ended', 'seeked', 'loadedmetadata', 'durationchange']) {
      video.addEventListener(event, () => send(readState(), true));
    }
    video.addEventListener('timeupdate', () => send(readState()));
    send(readState(), true);
  }
  const observer = new MutationObserver(() => {
    bindVideo();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  bindVideo();
  setInterval(() => {
    bindVideo();
    send(readState());
  }, 1000);
})();
