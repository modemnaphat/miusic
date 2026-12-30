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
  function imageUrl(element, musicSite) {
    const video = currentVideo();
    const pageImage = document.querySelector('meta[property="og:image"]')?.content || video?.poster || '';
    let mediaArtwork = '';
    if (musicSite) {
      try {
        const artwork = [...(navigator.mediaSession?.metadata?.artwork || [])]
          .filter(item => typeof item.src === 'string' && item.src);
        artwork.sort((a, b) => {
          const size = item => {
            const match = /^(\d+)x(\d+)$/.exec(item.sizes || '');
            return match ? Number(match[1]) * Number(match[2]) : 0;
          };
          return size(b) - size(a);
        });
        mediaArtwork = artwork[0]?.src || '';
      } catch {}
    }
    const candidates = musicSite
      ? [mediaArtwork, element?.currentSrc, element?.src, element?.getAttribute('src'), pageImage]
      : [video?.poster, pageImage, element?.currentSrc, element?.src, element?.getAttribute('src')];
    let value = '';
    for (const candidate of candidates) {
      if (typeof candidate !== 'string' || !candidate) continue;
      try {
        const parsed = new URL(candidate, location.href);
        if (parsed.protocol === 'https:') { value = parsed.href; break; }
      } catch {}
    }
    if (!musicSite || !value) return value;
    try {
      const url = new URL(value, location.href);
      if (url.hostname.endsWith('googleusercontent.com')) {
        url.pathname = url.pathname.replace(/=w\d+-h\d+[^/]*$/, '=w512-h512-l90-rj')
          .replace(/=s\d+[^/]*$/, '=s512');
        if (!/=(?:w\d+-h\d+|s\d+)(?:-|$)/.test(url.pathname)) url.pathname += '=w512-h512-l90-rj';
        value = url.href;
      }
    } catch {}
    return value;
  }
  function currentVideo() {
    return document.querySelector('#movie_player video.html5-main-video') || document.querySelector('video.html5-main-video') || document.querySelector('ytmusic-player video') || document.querySelector('video');
  }
  function currentPlayerData() {
    try {
      return document.querySelector('#movie_player')?.getVideoData?.() || null;
    } catch {}
    return null;
  }
  function currentVideoId(playerData) {
    const playerId = playerData?.video_id;
    if (typeof playerId === 'string' && playerId) return playerId;
    const pageUrl = new URL(location.href);
    return pageUrl.searchParams.get('v') || pageUrl.pathname.match(/^\/(?:shorts|live|embed)\/([^/?]+)/)?.[1] ||
      document.querySelector('ytd-watch-flexy')?.getAttribute('video-id') || '';
  }
  function readState() {
    const video = currentVideo();
    const musicSite = location.hostname === 'music.youtube.com';
    const playerData = musicSite ? null : currentPlayerData();
    const pageTitle = textOf([
      'ytmusic-player-bar .title', 'ytmusic-player-bar #title', 'ytmusic-player-bar [slot="title"]',
      'ytd-watch-metadata h1 yt-formatted-string', 'ytd-watch-metadata h1', '#title h1'
    ]) || (video ? (document.title || '').replace(/\s+-\s+YouTube(?: Music)?\s*$/, '').trim() : '');
    const pageArtist = textOf([
      'ytmusic-player-bar .subtitle', 'ytmusic-player-bar .byline', 'ytmusic-player-bar #byline', 'ytmusic-player-bar [slot="subtitle"]',
      'ytd-watch-metadata #owner #channel-name', 'ytd-watch-metadata #channel-name yt-formatted-string',
      'ytd-watch-metadata #channel-name', '#upload-info #channel-name'
    ]);
    const title = musicSite ? pageTitle : pageTitle || playerData?.title?.trim() || '';
    const artist = musicSite ? pageArtist : pageArtist || playerData?.author?.trim() || '';
    const videoId = currentVideoId(playerData);
    const imageElement = musicSite
      ? first(['ytmusic-player-bar #thumbnail img', 'ytmusic-player-bar #thumbnail',
        'ytmusic-player-page #song-image img', 'ytmusic-player-page #thumbnail img',
        'ytmusic-player-page #song-image', 'ytmusic-player-bar #song-image img',
        'ytmusic-player-bar img.image', 'ytmusic-player-bar .image', 'ytmusic-player-bar img'])
      : null;
    const image = musicSite ? imageUrl(imageElement, true)
      : videoId ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
        : imageUrl(imageElement, false);
    const id = videoId || title;
    const duration = Number.isFinite(video?.duration) ? Math.round(video.duration * 1000) : 0;
    const progress = Number.isFinite(video?.currentTime) ? Math.round(video.currentTime * 1000) : 0;
    const playing = Boolean(video && !video.paused && !video.ended);
    const trackUrl = videoId ? (musicSite ? 'https://music.youtube.com/watch?v=' : 'https://www.youtube.com/watch?v=') + encodeURIComponent(videoId) : '';
    const track = title ? { id, title, artist, image, url: trackUrl } : null;
    return { playing, progress, duration, track };
  }
  function send(state, force = false) {
    if (!state || typeof state !== 'object') return;
    const progress = Number.isFinite(state.progress) ? Math.max(0, state.progress) : 0;
    const duration = Number.isFinite(state.duration) ? Math.max(0, state.duration) : 0;
    const playing = Boolean(state.playing && state.track);
    const track = state.track && typeof state.track === 'object' ? state.track : null;
    const safeState = { playing, progress, duration, track };
    const identity = track ? [track.id, track.title, track.artist, track.image].join('|') : '';
    const changed = identity !== lastIdentity || playing !== lastPlaying;
    const heartbeat = track && Date.now() - lastSentAt >= 10000;
    const seeked = playing && Math.abs(progress - lastProgress) > 2500 && Date.now() - lastSentAt > 1500;
    if (!force && !changed && !heartbeat && !seeked) return;
    lastIdentity = identity;
    lastPlaying = playing;
    lastProgress = progress;
    lastSentAt = Date.now();
    try { chrome.runtime.sendMessage({ type: 'miusic-youtube-state', state: safeState }).catch(() => {}); } catch {}
  }
  function bindVideo() {
    const playerBar = document.querySelector('ytmusic-player-bar') || document.querySelector('ytd-watch-metadata');
    if (playerBar && playerBar !== observedBar) {
      observedBar = playerBar;
      barObserver.disconnect();
      barObserver.observe(playerBar, { childList: true, subtree: true, characterData: true,
        attributes: true, attributeFilter: ['src', 'srcset'] });
      playerBar.addEventListener('load', event => {
        if (event.target instanceof HTMLImageElement) send(readState());
      }, true);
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
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') send(readState(), true);
  });
  window.addEventListener('focus', () => send(readState(), true));
  bindVideo();
  setInterval(() => {
    bindVideo();
    send(readState());
  }, 1000);
})();
