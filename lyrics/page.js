// Synced lyrics, page side: shows timed lyrics in YouTube Music's own Lyrics tab.
(async function () {
  if (window.__pearLyricsReady || !window.pearLyrics) return;
  window.__pearLyricsReady = true;

  let settings = await window.pearLyrics.getSettings();
  if (!settings) return;

  const cache = new Map();  // video id -> { lyrics, failed }
  let shownId = null;       // video whose lyrics are on screen
  let loadingId = null;
  let lines = [];           // [{ time, el }], only for timed lyrics
  let current = -1;
  let userScrolledAt = 0;

  const panel = document.createElement('div');
  panel.id = 'pear-lyrics';
  panel.tabIndex = -1;
  for (const type of ['wheel', 'touchmove', 'pointerdown']) {
    panel.addEventListener(type, () => { userScrolledAt = Date.now(); }, { passive: true });
  }

  const player = () => document.querySelector('#movie_player');
  const lyricsTab = () => document.querySelectorAll('ytmusic-player-page #tabsContent > tp-yt-paper-tab')[1];

  function element(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    if (text) el.textContent = text;
    return el;
  }

  const clock = (ms) => Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');

  function currentSong() {
    const data = player()?.getVideoData?.();
    if (!data?.video_id || !data.title) return null;
    const media = navigator.mediaSession.metadata;
    const artists = [data.author];
    if (media?.title === data.title && media.artist !== data.author) artists.push(media.artist);
    return {
      id: data.video_id,
      title: data.title,
      artists: artists.filter(Boolean).map(a => a.replace(/ - Topic$/, '')),
      duration: player().getDuration?.() || 0
    };
  }

  function showColor(color) {
    if (color === 'theme') panel.style.removeProperty('--lyrics-color');
    else panel.style.setProperty('--lyrics-color', color);
  }

  // Called from the Lyrics menu. Previews while choosing, saves when the picker is done.
  window.__pearPickLyricsColor = () => {
    document.querySelector('#pear-lyrics-color')?.remove();
    const input = document.createElement('input');
    input.type = 'color';
    input.id = 'pear-lyrics-color';
    input.value = settings.color === 'theme' ? '#ffffff' : settings.color;
    input.addEventListener('input', () => showColor(input.value));
    input.addEventListener('change', () => {
      window.pearLyrics.setColor(input.value);
      input.remove();
    });
    document.body.appendChild(input);
    input.showPicker();
  };

  function applySettings() {
    panel.dataset.effect = settings.effect;
    panel.toggleAttribute('data-blur', settings.blur);
    panel.toggleAttribute('data-glow', settings.glow);
    panel.dataset.font = settings.fontStack ? 'custom' : settings.font;
    if (settings.fontStack) panel.style.setProperty('--lyrics-font', settings.fontStack);
    showColor(settings.color);
    panel.dataset.size = settings.size;
    panel.dataset.align = settings.align;
    panel.toggleAttribute('data-timestamps', settings.showTimestamps);
  }

  function showMessage(text) {
    lines = [];
    current = -1;
    panel.replaceChildren(element('p', 'pear-lyrics-message', text));
  }

  function render(lyrics) {
    lines = [];
    current = -1;
    userScrolledAt = 0;
    panel.toggleAttribute('data-synced', lyrics.synced);

    const content = lyrics.lines.map(({ time, text }) => {
      const el = element(lyrics.synced ? 'button' : 'p', 'pear-lyrics-line');
      if (lyrics.synced) {
        el.type = 'button';
        el.appendChild(element('span', 'pear-lyrics-time', clock(time)));
        el.addEventListener('click', () => {
          userScrolledAt = 0;
          player()?.seekTo?.(Math.max(0, time - settings.offset) / 1000, true);
        });
        lines.push({ time, el });
      }
      el.toggleAttribute('data-gap', !text);
      el.appendChild(element('span', 'pear-lyrics-text', text || (lyrics.synced ? settings.gapText : '')));
      return el;
    });

    const notes = ['Lyrics from LRCLib'];
    if (!lyrics.synced) notes.unshift('These lyrics have no timing');
    if (!lyrics.exact) notes.unshift('Closest match: ' + lyrics.title + ' by ' + lyrics.artist);
    panel.replaceChildren(...content, element('p', 'pear-lyrics-source', notes.join(' · ')));
    panel.scrollTop = 0;
  }

  async function load(song) {
    loadingId = song.id;
    showMessage('Looking for lyrics...');
    const result = await window.pearLyrics.find(song);
    if (!result.failed) cache.set(song.id, result);
    if (cache.size > 50) cache.delete(cache.keys().next().value);
    if (loadingId !== song.id) return; // the song changed meanwhile
    loadingId = null;
    shownId = song.id;
    if (result.lyrics) render(result.lyrics);
    else showMessage(result.failed ? 'Could not reach the lyrics service.' : 'No lyrics found for this song.');
  }

  // YouTube's own lyrics stay in place when we have nothing better
  const youtubeHasLyrics = () => !!document.querySelector(
    '#tab-renderer[page-type="MUSIC_PAGE_TYPE_TRACK_LYRICS"] ytmusic-description-shelf-renderer');

  function follow() {
    if (lines.length === 0 || player()?.classList.contains('ad-showing')) return;
    const now = player().getCurrentTime() * 1000 + settings.offset;
    let next = -1;
    while (next + 1 < lines.length && lines[next + 1].time <= now) next++;
    if (next === current) return;

    current = next;
    lines.forEach(({ el }, i) => {
      el.toggleAttribute('data-current', i === next);
      el.style.setProperty('--distance', Math.min(5, Math.abs(i - Math.max(0, next))));
    });

    showCurrent();
  }

  function showCurrent() {
    // Leave the view alone for a few seconds after the user scrolls it
    if (!lines[current] || Date.now() - userScrolledAt < 4000) return;
    const { el } = lines[current];
    // Smooth scrolling does not run while the window is hidden, so jump there instead
    const calm = document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.scrollTo({
      top: el.offsetTop - panel.clientHeight * 0.4 + el.offsetHeight / 2,
      behavior: calm ? 'auto' : 'smooth'
    });
  }

  // Hiding the window cuts off a scroll that is still running
  document.addEventListener('visibilitychange', showCurrent);

  function tick() {
    const side = document.querySelector('ytmusic-player-page #side-panel');
    const tab = lyricsTab();
    if (!side || !tab) return;

    const song = settings.enabled ? currentSong() : null;
    if (settings.enabled && song) tab.removeAttribute('disabled'); // YouTube disables it when it has no lyrics itself

    const open = !!song && tab.getAttribute('aria-selected') === 'true'
      && document.querySelector('ytmusic-app-layout')?.hasAttribute('player-page-open');
    if (!open) {
      // Keep the panel in place while the player page is merely closed
      if (!song || tab.getAttribute('aria-selected') !== 'true') side.removeAttribute('pear-lyrics-active');
      return;
    }

    if (song.id !== shownId && song.id !== loadingId) {
      const known = cache.get(song.id);
      if (known) {
        loadingId = null;
        shownId = song.id;
        if (known.lyrics) render(known.lyrics);
        else showMessage('No lyrics found for this song.');
      } else {
        shownId = null;
        load(song);
      }
    }

    const nothing = shownId === song.id && !panel.querySelector('.pear-lyrics-line');
    const active = !(nothing && youtubeHasLyrics());
    if (panel.parentElement !== side) side.appendChild(panel);
    side.toggleAttribute('pear-lyrics-active', active);
    if (active) follow();
  }

  window.pearLyrics.onSettings(next => {
    const refetch = next.allowInexact !== settings.allowInexact;
    const redraw = refetch || next.gapText !== settings.gapText;
    settings = next;
    applySettings();
    if (refetch) cache.clear();
    if (redraw) {
      shownId = null;
      loadingId = null;
    }
    tick();
  });

  applySettings();
  setInterval(tick, 100);
})();
