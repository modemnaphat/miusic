(() => {
  if (window.__miusicYtMusicBridgeLoaded) return;
  window.__miusicYtMusicBridgeLoaded = true;

  let lastVideo = null;
  let lastIdentity = '';
  let lastPlaying = null;
  let lastSentAt = 0;
  let lastProgress = 0;
  let observedRoots = new Set();
  let scanQueued = false;
  const trackCache = new Map();

  const selectors = {
    title: [
      'ytmusic-player-bar .title', 'ytmusic-player-bar #title', 'ytmusic-player-bar [slot="title"]',
      'ytmusic-player-page .title', 'ytmusic-player-page #title', 'ytmusic-player-page [slot="title"]',
      'ytmusic-player-page yt-formatted-string.title', 'ytmusic-player-bar yt-formatted-string.title'
    ],
    artist: [
      'ytmusic-player-bar .subtitle', 'ytmusic-player-bar .byline', 'ytmusic-player-bar #byline', 'ytmusic-player-bar [slot="subtitle"]',
      'ytmusic-player-page .subtitle', 'ytmusic-player-page .byline', 'ytmusic-player-page #byline',
      'ytmusic-player-page [slot="subtitle"]', 'ytmusic-player-page #artists yt-formatted-string'
    ],
    image: [
      'ytmusic-player-bar #thumbnail img', 'ytmusic-player-bar #song-image img', 'ytmusic-player-bar img.image',
      'ytmusic-player-page #song-image img', 'ytmusic-player-page #thumbnail img', 'ytmusic-player-page img.image',
      'ytmusic-player-page #song-image', 'ytmusic-player-page #thumbnail',
      'ytmusic-player-bar img#img', 'ytmusic-player-page img#img', 'ytmusic-player-bar #thumbnail'
    ]
  };

  function first(selectorsToTry) {
    for (const selector of selectorsToTry) {
      const element = document.querySelector(selector);
      if (element) return element;
    }
    return null;
  }

  function textOf(selectorsToTry) {
    const element = first(selectorsToTry);
    return (element?.innerText || element?.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function currentVideo() {
    return document.querySelector('ytmusic-player video.html5-main-video') ||
      document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function upgradedImage(value) {
    if (!value || typeof value !== 'string') return '';
    try {
      const url = new URL(value, location.href);
      if (url.protocol !== 'https:') return '';
      // YouTube Music often exposes a tiny 120px thumbnail even when the same
      // image is available at a larger size on Google's image CDN.
      if (url.hostname.endsWith('googleusercontent.com')) {
        url.pathname = url.pathname.replace(/=w\d+-h\d+([^/]*)$/, '=w512-h512$1');
        if (url.searchParams.has('w')) url.searchParams.set('w', '512');
        if (url.searchParams.has('h')) url.searchParams.set('h', '512');
        if (url.searchParams.has('sz')) url.searchParams.set('sz', '512');
      }
      return url.href;
    } catch { return ''; }
  }

  function imageCandidates() {
    const result = [];
    const metadata = navigator.mediaSession?.metadata;
    for (const artwork of metadata?.artwork || []) {
      const size = (artwork.sizes || '').split(/[x\s]+/).map(Number);
      result.push({ url: artwork.src, rank: (size[0] || 0) * (size[1] || 0) + 1_000_000 });
    }
    for (const selector of selectors.image) {
      const node = document.querySelector(selector);
      if (!node) continue;
      const img = node.matches('img') ? node : node.querySelector('img');
      if (!img) continue;
      const candidates = (img.srcset || img.getAttribute('srcset') || '').split(',');
      for (const candidate of candidates) {
        const [url, descriptor] = candidate.trim().split(/\s+/, 2);
        const rank = descriptor?.endsWith('w') ? Number.parseInt(descriptor, 10) : Number.parseFloat(descriptor || '1') * 1000;
        result.push({ url, rank: Number.isFinite(rank) ? rank : 0 });
      }
      result.push({ url: img.currentSrc || img.src || img.getAttribute('data-src'), rank: 500 });
      result.push({ url: node.getAttribute('src') || node.getAttribute('data-src'), rank: 300 });
    }
    const meta = document.querySelector('meta[property="og:image"]');
    if (meta?.content) result.push({ url: meta.content, rank: 100 });
    return result.map(item => ({ ...item, url: upgradedImage(item.url) }))
      .filter(item => item.url)
      .sort((a, b) => b.rank - a.rank);
  }

  function readState() {
    const video = currentVideo();
    const media = navigator.mediaSession?.metadata;
    const videoId = new URL(location.href).searchParams.get('v') || '';
    const id = videoId || media?.title || '';
    const prior = id ? trackCache.get(id) : null;

    let title = (media?.title || '').trim() || textOf(selectors.title);
    if (!title) {
      const pageTitle = (document.title || '').replace(/\s*[-–]\s*YouTube Music\s*$/i, '').trim();
      if (pageTitle && !/^YouTube Music$/i.test(pageTitle)) title = pageTitle;
    }
    let artist = (media?.artist || '').trim() || textOf(selectors.artist);
    const image = imageCandidates()[0]?.url || '';

    if (title) {
      const details = { title, artist, image };
      if (id) {
        trackCache.set(id, {
          title: details.title,
          artist: details.artist || prior?.artist || '',
          image: details.image || prior?.image || ''
        });
        if (trackCache.size > 40) trackCache.delete(trackCache.keys().next().value);
      }
    } else if (prior) {
      title = prior.title;
      artist = artist || prior.artist;
    }
    const finalImage = image || prior?.image || '';
    const duration = Number.isFinite(video?.duration) ? Math.round(video.duration * 1000) : 0;
    const progress = Number.isFinite(video?.currentTime) ? Math.round(video.currentTime * 1000) : 0;
    const playing = Boolean(video && !video.paused && !video.ended);
    const url = videoId ? 'https://music.youtube.com/watch?v=' + encodeURIComponent(videoId) : '';
    const track = title ? {
      id: videoId || title,
      title,
      artist: artist || 'Unknown artist',
      image: finalImage,
      url
    } : null;
    return { playing, progress, duration, track };
  }

  function send(state, force = false) {
    if (!state || !Number.isFinite(state.progress) || !Number.isFinite(state.duration)) return;
    // Player metadata can be empty for a few frames during a track transition.
    // Keep the last complete server snapshot until YouTube Music provides a title.
    if (!state.track && lastIdentity) return;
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

  function scan() {
    scanQueued = false;
    const root = document.querySelector('ytmusic-player-bar');
    const page = document.querySelector('ytmusic-player-page');
    for (const node of [root, page]) {
      if (!node || observedRoots.has(node)) continue;
      observedRoots.add(node);
      new MutationObserver(queueScan).observe(node, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['src', 'srcset', 'data-src'] });
    }

    const video = currentVideo();
    if (video && video !== lastVideo) {
      lastVideo = video;
      for (const event of ['play', 'playing', 'pause', 'ended', 'seeked', 'loadedmetadata', 'durationchange']) {
        video.addEventListener(event, () => send(readState(), true));
      }
      video.addEventListener('timeupdate', () => send(readState()));
    }
    send(readState());
  }

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    queueMicrotask(scan);
  }

  new MutationObserver(queueScan).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('yt-navigate-finish', queueScan);
  window.addEventListener('popstate', queueScan);
  document.addEventListener('visibilitychange', queueScan);
  window.addEventListener('focus', queueScan);
  scan();
  setInterval(scan, 750);
})();
