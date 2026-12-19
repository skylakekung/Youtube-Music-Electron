// Synced lyrics, main process side: settings, the Lyrics menu and the LRCLib lookup.
// The approach (LRCLib, timed lines in the Lyrics tab, line effects) is inspired by
// Pear Desktop's synced-lyrics plugin: https://github.com/pear-devs/pear-desktop
const { app, ipcMain, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { isFontSetting, fontStack, fontMenuItems } = require('../fonts/main');

const API = 'https://lrclib.net/api/search';

const DEFAULTS = {
  enabled: true,
  effect: 'soft',
  blur: true,
  glow: true,
  font: 'app',
  color: 'theme', // or any #rrggbb
  size: 'medium',
  align: 'left',
  offset: 0, // ms, positive shows lines earlier
  gapText: '♪',
  showTimestamps: false,
  allowInexact: true
};

const CHOICES = {
  effect: [['soft', 'Soft Scale'], ['scale', 'Scale'], ['slide', 'Slide'], ['focus', 'Focus'], ['none', 'Plain']],
  size: [['small', 'Small'], ['medium', 'Medium'], ['large', 'Large'], ['huge', 'Extra Large']],
  align: [['left', 'Left'], ['center', 'Centre']],
  offset: [[1000, '1 s earlier'], [500, '0.5 s earlier'], [250, '0.25 s earlier'], [0, 'As timed'], [-250, '0.25 s later'], [-500, '0.5 s later'], [-1000, '1 s later']],
  gapText: [['♪', '♪'], ['• • •', '• • •'], ['...', '...'], ['', 'Nothing']]
};

const FONTS = [['app', 'Same as App'], ['youtube', 'YouTube Music'], ['system', 'System Default']];

const COLORS = [
  ['theme', 'Match Theme'], ['#ffffff', 'White'], ['#000000', 'Black'], ['#ff7ab8', 'Pink'], ['#ff5c5c', 'Red'],
  ['#ff9f43', 'Orange'], ['#ffd54a', 'Yellow'], ['#5fd38d', 'Green'], ['#5aa9ff', 'Blue'], ['#b48cff', 'Purple']
];
const isColor = (value) => value === 'theme' || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value));

/* ---------- Settings ---------- */

const settingsPath = () => path.join(app.getPath('userData'), 'pear-lyrics.json');

function loadSettings() {
  const settings = { ...DEFAULTS };
  try {
    if (fs.existsSync(settingsPath())) {
      const saved = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
      // Blur and glow used to be part of the 'fancy' effect; keep the look people had
      if (saved.effect && saved.blur === undefined) {
        saved.blur = saved.glow = saved.effect === 'fancy';
        if (saved.effect === 'fancy') saved.effect = 'soft';
      }
      for (const [name, fallback] of Object.entries(DEFAULTS)) {
        const valid = name === 'color' ? isColor(saved[name])
          : name === 'font' ? isFontSetting(saved[name], FONTS.map(([value]) => value))
          : CHOICES[name]
          ? CHOICES[name].some(([value]) => value === saved[name])
          : typeof saved[name] === typeof fallback;
        if (valid) settings[name] = saved[name];
      }
    }
  } catch (e) {
    console.error('Failed to load lyrics settings:', e);
  }
  return settings;
}

/* ---------- LRC parsing ---------- */

function parseLrc(text) {
  const shift = Number(text.match(/^\[offset:\s*([+-]?\d+)\s*\]/mi)?.[1] || 0);
  const lines = [];

  for (const raw of text.split('\n')) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)];
    if (stamps.length === 0) continue;
    const words = raw.replace(/\[[^\]]*\]/g, '').replace(/<\d+:\d+(?:\.\d+)?>/g, '').trim();
    for (const [, min, sec, frac = '0'] of stamps) {
      const time = Number(min) * 60000 + Number(sec) * 1000 + Number(frac.slice(0, 3).padEnd(3, '0')) - shift;
      lines.push({ time: Math.max(0, time), text: words });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  if (lines.length > 0 && lines[0].time > 3000) lines.unshift({ time: 0, text: '' });
  return lines.filter((line, i) => line.text || lines[i - 1]?.text !== '');
}

/* ---------- Matching ---------- */

const normalize = (text) => String(text || '')
  .toLowerCase()
  .normalize('NFKD')
  .replace(/\p{Diacritic}/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

// "Song (Official Video) [4K]" -> "Song", but "Song (Remix)" is left alone
const cleanTitle = (title) => title
  .replace(/[([][^)\]]*\b(official|video|audio|lyrics?|visuali[sz]er|remaster(ed)?|mv|m\/v|4k|hd|feat\.?|ft\.?)\b[^)\]]*[)\]]/gi, '')
  .replace(/\s{2,}/g, ' ')
  .trim() || title;

const splitArtists = (artists) => artists
  .flatMap(name => String(name || '').split(/\s*(?:,|&|;| x | feat\.? | ft\.? | and )\s*/i))
  .map(normalize)
  .filter(Boolean);

const overlaps = (a, b) => !!a && !!b && (a === b || ` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));

function pickBest(results, song, requireArtist) {
  const title = normalize(cleanTitle(song.title));
  const artists = splitArtists(song.artists);

  return results
    .filter(item => !item.instrumental && (item.syncedLyrics || item.plainLyrics))
    .map(item => {
      const itemArtists = splitArtists([item.artistName]);
      return {
        item,
        gap: Math.abs(item.duration - song.duration),
        titleOk: overlaps(title, normalize(cleanTitle(item.trackName))),
        // Uploads often name the artist in the title instead of the channel
        artistOk: itemArtists.some(a => artists.some(b => overlaps(a, b)) || overlaps(title, a))
      };
    })
    .filter(({ gap, titleOk, artistOk }) => titleOk && (requireArtist ? artistOk && gap <= 15 : gap <= 3))
    // Timed lyrics first, then the closest length
    .sort((a, b) => (!!b.item.syncedLyrics - !!a.item.syncedLyrics) || (a.gap - b.gap))[0]?.item;
}

async function query(params) {
  const response = await net.fetch(`${API}?${new URLSearchParams(params)}`, {
    headers: { 'User-Agent': 'YTMusicElectron' },
    credentials: 'omit',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`LRCLib answered ${response.status}`);
  const results = await response.json();
  return Array.isArray(results) ? results : [];
}

async function findLyrics(song, allowInexact) {
  const title = cleanTitle(song.title);
  let exact = true;
  let best = pickBest(await query({ track_name: title, artist_name: song.artists[0] }), song, true);

  if (!best) {
    const results = await query({ q: title });
    best = pickBest(results, song, true);
    if (!best && allowInexact) {
      best = pickBest(results, song, false);
      exact = false;
    }
  }
  if (!best) return null;

  const lines = best.syncedLyrics ? parseLrc(best.syncedLyrics) : [];
  return {
    synced: lines.length > 0,
    lines: lines.length > 0 ? lines : String(best.plainLyrics || '').split('\n').map(text => ({ text: text.trim() })),
    exact,
    title: best.trackName,
    artist: best.artistName
  };
}

function cleanSong(song) {
  const artists = Array.isArray(song?.artists) ? song.artists.filter(a => typeof a === 'string' && a).slice(0, 5) : [];
  if (typeof song?.title !== 'string' || !song.title || artists.length === 0) return null;
  return { title: song.title.slice(0, 200), artists: artists.map(a => a.slice(0, 200)), duration: Number(song.duration) || 0 };
}

/* ---------- Setup ---------- */

// isAllowed(event): whether the page may use this. onChange(settings): settings changed.
// onPickColor(), onPickFont(target): the user wants the colour or font picker.
function createLyrics({ isAllowed, onChange, onPickColor, onPickFont }) {
  const settings = loadSettings();
  const forPage = () => ({ ...settings, fontStack: fontStack(settings.font) });

  function set(name, value) {
    settings[name] = value;
    try {
      fs.writeFileSync(settingsPath(), JSON.stringify(settings, null, 2));
    } catch (e) {
      console.error('Failed to save lyrics settings:', e);
    }
    onChange(forPage());
  }

  ipcMain.handle('pear-lyrics-settings', (event) => isAllowed(event) ? forPage() : null);
  ipcMain.handle('pear-lyrics-find', async (event, rawSong) => {
    const song = isAllowed(event) && settings.enabled && cleanSong(rawSong);
    if (!song) return { lyrics: null };
    try {
      return { lyrics: await findLyrics(song, settings.allowInexact) };
    } catch (e) {
      console.error('Failed to fetch lyrics:', e.message);
      return { lyrics: null, failed: true };
    }
  });

  ipcMain.on('pear-lyrics-color', (event, color) => {
    if (isAllowed(event) && isColor(color)) set('color', color.toLowerCase());
  });

  const colorMenu = () => {
    const custom = !COLORS.some(([value]) => value === settings.color);
    return {
      label: 'Colour',
      enabled: settings.enabled,
      submenu: [
        ...COLORS.map(([value, label]) => ({
          label,
          type: 'radio',
          checked: settings.color === value,
          click: () => set('color', value)
        })),
        {
          label: custom ? `Custom (${settings.color})...` : 'Custom...',
          type: 'radio',
          checked: custom,
          click: onPickColor
        }
      ]
    };
  };

  const checkbox = (name, label) => ({
    label,
    type: 'checkbox',
    checked: settings[name],
    enabled: name === 'enabled' || settings.enabled,
    click: (item) => set(name, item.checked)
  });
  const choice = (name, label) => ({
    label,
    enabled: settings.enabled,
    submenu: CHOICES[name].map(([value, text]) => ({
      label: text,
      type: 'radio',
      checked: settings[name] === value,
      click: () => set(name, value)
    }))
  });

  return {
    menuItems: () => [
      checkbox('enabled', 'Synced Lyrics'),
      { type: 'separator' },
      choice('effect', 'Line Effect'),
      checkbox('blur', 'Blur Other Lines'),
      checkbox('glow', 'Glow on Current Line'),
      {
        label: 'Font',
        enabled: settings.enabled,
        submenu: fontMenuItems({
          value: settings.font,
          keywords: FONTS,
          onChoose: (font) => set('font', font),
          onPick: () => onPickFont({
            title: 'Lyrics Font',
            current: () => settings.font,
            choose: (font) => set('font', font)
          })
        })
      },
      colorMenu(),
      choice('size', 'Text Size'),
      choice('align', 'Alignment'),
      choice('offset', 'Timing'),
      choice('gapText', 'Show During Breaks'),
      { type: 'separator' },
      checkbox('showTimestamps', 'Show Timestamps'),
      checkbox('allowInexact', 'Allow Less Certain Matches')
    ]
  };
}

module.exports = { createLyrics, parseLrc, pickBest, cleanTitle };
