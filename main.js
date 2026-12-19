const { app, BrowserWindow, nativeTheme, Menu, session, shell, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { createLyrics } = require('./lyrics/main');
const { isFontSetting, fontStack, openFontPicker, fontMenuItems } = require('./fonts/main');

if (process.platform === 'linux') {
  // Let Electron use native Wayland on Wayland sessions and X11 on X11 sessions.
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  app.commandLine.appendSwitch('enable-transparent-visuals');
}

let mainWindow;

const isMac = process.platform === 'darwin';

// --- CRITICAL FIX: Use userData instead of __dirname ---
// This ensures the folder is outside the read-only .asar archive
const extensionsPath = path.join(app.getPath('userData'), 'extensions');

if (!fs.existsSync(extensionsPath)) {
  fs.mkdirSync(extensionsPath);
}

// -------------------------------------------------------
// PRELOAD: Write a tiny preload.js to userData so that the
// injected page code can call ipcRenderer even with
// contextIsolation: true. pearWindowControls is only used
// on Windows / Linux, the others on every platform.
// -------------------------------------------------------
const preloadPath = path.join(app.getPath('userData'), 'pear-preload.js');
fs.writeFileSync(preloadPath, `
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('pearWindowControls', {
  close:    () => ipcRenderer.send('pear-win-close'),
  minimize: () => ipcRenderer.send('pear-win-minimize'),
  maximize: () => ipcRenderer.send('pear-win-maximize'),
  menu:     () => ipcRenderer.send('pear-win-menu'),
  isMaximized: (cb) => {
    ipcRenderer.on('pear-win-maximized-state', (_e, v) => cb(v));
    ipcRenderer.send('pear-win-query-maximized');
  }
});
contextBridge.exposeInMainWorld('pearSections', {
  getHidden: () => ipcRenderer.invoke('pear-sections-get'),
  hide:      (section) => ipcRenderer.send('pear-sections-hide', section),
  report:    (sections) => ipcRenderer.send('pear-sections-report', sections),
  onChange:  (cb) => ipcRenderer.on('pear-sections-changed', (_e, keys) => cb(keys))
});
contextBridge.exposeInMainWorld('pearLyrics', {
  getSettings: () => ipcRenderer.invoke('pear-lyrics-settings'),
  find:        (song) => ipcRenderer.invoke('pear-lyrics-find', song),
  setColor:    (color) => ipcRenderer.send('pear-lyrics-color', color),
  onSettings:  (cb) => ipcRenderer.on('pear-lyrics-changed', (_e, settings) => cb(settings))
});
`);

// IPC handlers for the injected window controls (Windows / Linux only)
ipcMain.on('pear-win-close',    () => mainWindow?.close());
ipcMain.on('pear-win-minimize', () => mainWindow?.minimize());
ipcMain.on('pear-win-maximize', () => {
  if (!mainWindow) return;
  mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
});
ipcMain.on('pear-win-query-maximized', (e) => {
  e.sender.send('pear-win-maximized-state', mainWindow?.isMaximized() ?? false);
});
ipcMain.on('pear-win-menu', (event) => {
  const menu = Menu.getApplicationMenu();
  if (menu) menu.popup({ window: BrowserWindow.fromWebContents(event.sender) });
});

// Track loaded extensions so we can access their IDs and remove them
const loadedExtensions = {};

// --- EXTENSION SAVING LOGIC ---
const settingsPath = path.join(app.getPath('userData'), 'pear-extensions.json');

function loadExtensionSettings() {
  try {
    if (fs.existsSync(settingsPath)) {
      return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }
  } catch (e) {
    console.error('Failed to load extension settings:', e);
  }
  return { enabledExtensions: [] };
}

function saveExtensionSettings(settings) {
  try {
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } catch (e) {
    console.error('Failed to save extension settings:', e);
  }
}

// --- HIDDEN SECTIONS ---
// Sections are remembered by page + heading, so they stay hidden after a restart.
const sectionsPath = path.join(app.getPath('userData'), 'pear-sections.json');
const hiddenSections = loadHiddenSections(); // Map of key -> label
let pageSections = [];                       // Sections on the page being viewed

function cleanSection(section) {
  if (typeof section?.key !== 'string' || typeof section?.label !== 'string') return null;
  if (!section.key || section.key.length > 500) return null;
  const clean = { key: section.key, label: section.label.slice(0, 100) };
  const group = section.group && cleanSection({ key: section.group.key, label: section.group.label });
  if (group) clean.group = group; // e.g. all "Similar to <artist>" sections
  return clean;
}

function loadHiddenSections() {
  try {
    if (fs.existsSync(sectionsPath)) {
      const saved = JSON.parse(fs.readFileSync(sectionsPath, 'utf8'));
      return new Map(saved.hidden.map(cleanSection).filter(Boolean).map(s => [s.key, s.label]));
    }
  } catch (e) {
    console.error('Failed to load hidden sections:', e);
  }
  return new Map();
}

function hiddenSectionsChanged() {
  try {
    const hidden = [...hiddenSections].map(([key, label]) => ({ key, label }));
    fs.writeFileSync(sectionsPath, JSON.stringify({ hidden }, null, 2));
  } catch (e) {
    console.error('Failed to save hidden sections:', e);
  }
  mainWindow?.webContents.send('pear-sections-changed', [...hiddenSections.keys()]);
  buildMenu();
}

function setSectionHidden({ key, label }, hidden) {
  if (hidden) hiddenSections.set(key, label);
  else hiddenSections.delete(key);
  hiddenSectionsChanged();
}

// Only YouTube Music itself may use these, not e.g. the Google sign-in page
function isFromYouTubeMusic(event) {
  return event.senderFrame?.origin === 'https://music.youtube.com';
}

ipcMain.handle('pear-sections-get', (event) =>
  isFromYouTubeMusic(event) ? [...hiddenSections.keys()] : []);
ipcMain.on('pear-sections-hide', (event, section) => {
  const clean = isFromYouTubeMusic(event) && cleanSection(section);
  if (clean) setSectionHidden(clean, true);
});
ipcMain.on('pear-sections-report', (event, sections) => {
  if (!isFromYouTubeMusic(event) || !Array.isArray(sections)) return;
  pageSections = sections.slice(0, 100).map(cleanSection).filter(Boolean);
  buildMenu();
});

// --- SYNCED LYRICS ---
const lyrics = createLyrics({
  isAllowed: isFromYouTubeMusic,
  onChange: (settings) => {
    mainWindow?.webContents.send('pear-lyrics-changed', settings);
    buildMenu();
  },
  onPickColor: () => {
    buildMenu(); // the tick only moves once a colour is actually chosen
    // Opening a colour picker needs a user gesture, hence the true
    mainWindow?.webContents.executeJavaScript('window.__pearPickLyricsColor?.()', true)
      .catch(e => console.error('Failed to open the colour picker:', e));
  },
  onPickFont: (target) => openFontPicker(mainWindow, target)
});

// --- APP FONT ---
const appearancePath = path.join(app.getPath('userData'), 'pear-appearance.json');
const APP_FONTS = [['youtube', 'YouTube Music'], ['system', 'System Default']];
let appFont = loadAppFont();

function loadAppFont() {
  try {
    if (fs.existsSync(appearancePath)) {
      const { font } = JSON.parse(fs.readFileSync(appearancePath, 'utf8'));
      if (isFontSetting(font, APP_FONTS.map(([value]) => value))) return font;
    }
  } catch (e) {
    console.error('Failed to load appearance settings:', e);
  }
  return 'youtube';
}

function setAppFont(font) {
  appFont = font;
  try {
    fs.writeFileSync(appearancePath, JSON.stringify({ font }, null, 2));
  } catch (e) {
    console.error('Failed to save appearance settings:', e);
  }
  applyAppFont();
  buildMenu();
}

function applyAppFont() {
  const stack = fontStack(appFont);
  const css = stack ? `body * { font-family: ${stack} !important; }` : '';
  mainWindow?.webContents.executeJavaScript(`(() => {
    let style = document.querySelector('#pear-app-font');
    if (!style) {
      style = document.createElement('style');
      style.id = 'pear-app-font';
      document.head.appendChild(style);
    }
    style.textContent = ${JSON.stringify(css)};
  })()`).catch(e => console.error('Failed to apply the font:', e));
}

function appFontMenuItems() {
  return fontMenuItems({
    value: appFont,
    keywords: APP_FONTS,
    onChoose: setAppFont,
    onPick: () => openFontPicker(mainWindow, {
      title: 'App Font',
      current: () => appFont,
      choose: setAppFont
    })
  });
}

function sectionMenuItems() {
  const toItem = ({ key, label, group }) => {
    const groupHidden = !!group && hiddenSections.has(group.key);
    return {
      label: label.replace(/&/g, '&&'),
      type: 'checkbox',
      checked: !groupHidden && !hiddenSections.has(key),
      enabled: !groupHidden, // controlled by the group's own item
      click: (menuItem) => setSectionHidden({ key, label }, !menuItem.checked)
    };
  };

  const groups = [...new Map(pageSections.filter(s => s.group).map(s => [s.group.key, s.group])).values()];
  const onPage = new Set([...groups, ...pageSections].map(s => s.key));
  const elsewhere = [...hiddenSections]
    .filter(([key]) => !onPage.has(key))
    .map(([key, label]) => ({ key, label }));

  return [
    { label: 'Ticked sections are shown', enabled: false },
    ...(groups.length > 0 ? [...groups.map(toItem), { type: 'separator' }] : []),
    ...(pageSections.length > 0
      ? pageSections.map(toItem)
      : [{ label: 'No sections on this page', enabled: false }]),
    ...(elsewhere.length > 0
      ? [{ type: 'separator' }, { label: 'Hidden, not on this page right now', enabled: false }, ...elsewhere.map(toItem)]
      : []),
    { type: 'separator' },
    {
      label: 'Show All Hidden Sections',
      enabled: hiddenSections.size > 0,
      click: () => {
        hiddenSections.clear();
        hiddenSectionsChanged();
      }
    }
  ];
}

// Helper function to open extension HTML pages in a popup window
function openExtensionPage(ext, htmlPage, title) {
  if (!ext || !htmlPage) return;

  const extWindow = new BrowserWindow({
    width: 400,
    height: 600,
    title: title,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false
    }
  });

  extWindow.loadURL(`chrome-extension://${ext.id}/${htmlPage}`);
}

let extensionMenuItems = [];

async function setupExtensionsMenu() {
  const dirs = fs.readdirSync(extensionsPath, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => dirent.name);

  const items = [];
  const settings = loadExtensionSettings();

  for (const dir of dirs) {
    const extPath = path.join(extensionsPath, dir);
    let manifest;

    try {
      manifest = require(path.join(extPath, 'manifest.json'));
    } catch (e) {
      console.warn(`Skipping ${dir}: No valid manifest.json found.`);
      continue;
    }

    const extName = manifest.name || dir;
    const popupHtml = manifest.action?.default_popup || manifest.browser_action?.default_popup;
    const optionsHtml = manifest.options_ui?.page || manifest.options_page;

    let isLoaded = false;

    if (settings.enabledExtensions.includes(dir) && !loadedExtensions[extPath]) {
      try {
        const ext = await session.defaultSession.extensions.loadExtension(extPath);
        loadedExtensions[extPath] = ext;
        isLoaded = true;
        console.log(`Auto-loaded extension: ${extName}`);
      } catch (err) {
        console.error(`Failed to auto-load ${extName}:`, err);
      }
    } else if (loadedExtensions[extPath]) {
      isLoaded = true;
    }

    items.push({
      label: extName,
      submenu: [
        {
          label: 'Enable Extension',
          type: 'checkbox',
          checked: isLoaded,
          click: async (menuItem) => {
            if (menuItem.checked) {
              try {
                const ext = await session.defaultSession.extensions.loadExtension(extPath);
                loadedExtensions[extPath] = ext;

                if (!settings.enabledExtensions.includes(dir)) {
                  settings.enabledExtensions.push(dir);
                  saveExtensionSettings(settings);
                }

                console.log(`Enabled extension: ${extName}`);
                setupExtensionsMenu();
              } catch (err) {
                console.error(`Failed to load extension ${extName}:`, err);
                menuItem.checked = false;
              }
            } else {
              const ext = loadedExtensions[extPath];
              if (ext) {
                session.defaultSession.extensions.removeExtension(ext.id);
                delete loadedExtensions[extPath];

                settings.enabledExtensions = settings.enabledExtensions.filter(d => d !== dir);
                saveExtensionSettings(settings);

                console.log(`Disabled extension: ${extName}`);
                setupExtensionsMenu();
              }
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Open Menu (Popup)',
          enabled: isLoaded && !!popupHtml,
          click: () => {
            const ext = loadedExtensions[extPath];
            openExtensionPage(ext, popupHtml, `${extName} - Menu`);
          }
        },
        {
          label: 'Open Options',
          enabled: isLoaded && !!optionsHtml,
          click: () => {
            const ext = loadedExtensions[extPath];
            openExtensionPage(ext, optionsHtml, `${extName} - Options`);
          }
        }
      ]
    });
  }

  extensionMenuItems = items;
  buildMenu();
}

function buildMenu() {
  const menu = Menu.buildFromTemplate([
    {
      label: 'App',
      submenu: [
        { role: 'quit' }
      ]
    },
    {
      label: 'Extensions',
      submenu: [
        {
          label: 'Open Extensions Folder...',
          click: () => {
            shell.openPath(extensionsPath);
          }
        },
        { type: 'separator' },
        ...(extensionMenuItems.length > 0
          ? extensionMenuItems
          : [{ label: 'No extensions found in folder', enabled: false }])
      ]
    },
    {
      label: 'Sections',
      submenu: sectionMenuItems()
    },
    {
      label: 'Lyrics',
      submenu: lyrics.menuItems()
    },
    {
      label: 'View',
      submenu: [
        { label: 'Font', submenu: appFontMenuItems() },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' }
      ]
    }
  ]);

  Menu.setApplicationMenu(menu);
}

async function createWindow() {
  await setupExtensionsMenu();

  // ═══════════════════════════════════════════════════════════
  //  macOS
  // ═══════════════════════════════════════════════════════════
  if (isMac) {
    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      vibrancy: 'under-window',
      visualEffectState: 'active',
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 15, y: 21 },
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: preloadPath
      }
    });

  // ═══════════════════════════════════════════════════════════
  //  Windows — Acrylic Blur
  // ═══════════════════════════════════════════════════════════
  } else if (process.platform === 'win32') {
    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      frame: false,
      transparent: false, // Must be false on Windows for backgroundMaterial to work
      backgroundMaterial: 'acrylic', // OS-level blur (Mica is also an option for Win11)
      backgroundColor: '#00000000', 
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: preloadPath         
      }
    });

    mainWindow.on('maximize',   () => mainWindow.webContents.send('pear-win-maximized-state', true));
    mainWindow.on('unmaximize', () => mainWindow.webContents.send('pear-win-maximized-state', false));

  // ═══════════════════════════════════════════════════════════
  //  Linux — transparent frameless window; compositor effects are compositor controlled
  // ═══════════════════════════════════════════════════════════
  } else {
    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: preloadPath         
      }
    });

    mainWindow.on('maximize',   () => mainWindow.webContents.send('pear-win-maximized-state', true));
    mainWindow.on('unmaximize', () => mainWindow.webContents.send('pear-win-maximized-state', false));
  }

  mainWindow.loadURL('https://music.youtube.com');

  mainWindow.webContents.on('did-finish-load', () => {

    /* ---------- BASE + CLEANUP ---------- */
    mainWindow.webContents.insertCSS(`
      body, ytm-app, ytm-music-app, ytmusic-app-layout, ytmusic-player-page {
        background: transparent !important;
        background-image: none !important;
      }

      * {
        background-image: none !important;
      }

      ytmusic-nav-bar #left-content {
        margin-left: 68px !important;
        margin-bottom: 8px !important;
      }

      ytmusic-nav-bar #left-content #guide-button,
      ytmusic-nav-bar #left-content ytmusic-logo {
        zoom: 0.9;
      }

      ytmusic-nav-bar .cast-button {
        display: none !important;
      }

      /* Full sidebar at 90% (YouTube switches to the icon-only sidebar below 936px) */
      @media (min-width: 936px) {
        ytmusic-app:not([guide-collapsed]):not([is-hidden-guide-page]) {
          --ytmusic-guide-width: 216px;
          --app-drawer-width: 216px;
        }

        ytmusic-app #guide-content ytmusic-guide-renderer {
          zoom: 0.9;
          height: calc((100vh - var(--ytmusic-nav-bar-height)) / 0.9) !important;
          /* Playlists scroll above the account button instead of behind it */
          padding-bottom: 70px !important;
        }

        ytmusic-app #guide-content ytmusic-guide-renderer #sections {
          overflow: hidden auto;
        }
      }

      /* Account button, bottom left. Very narrow windows have no sidebar, so it stays in the header there. */
      @media (min-width: 616px) {
        ytmusic-nav-bar ytmusic-settings-button.settings-button {
          position: fixed !important;
          left: 21px !important;
          bottom: 16px !important;
          margin: 0 !important;
        }
      }

      ytmusic-nav-bar ytmusic-settings-button yt-icon-button,
      ytmusic-nav-bar ytmusic-settings-button yt-img-shadow {
        width: 30px !important;
        height: 30px !important;
      }

      ytmusic-nav-bar ytmusic-settings-button yt-img-shadow img {
        width: 100% !important;
        height: 100% !important;
      }

      /* Account menu: YouTube hard-codes a dark grey here, so follow ThemeSong's menu colour when it is active */
      .ytmusicMultiPageMenuRendererHost {
        background: var(--ts-listbox-color, var(--ts-playerbar-color, rgb(40, 40, 40))) !important;
      }

      @container style(--ts-primary-text-color) {
        .ytmusicMultiPageMenuRendererHost :is(#channel-handle, #channel-title, #title, h2),
        .ytmusicMultiPageMenuRendererHost ytd-simple-menu-header-renderer {
          color: var(--ts-primary-text-color) !important;
        }

        .ytmusicMultiPageMenuRendererHost yt-multi-page-menu-section-renderer,
        .ytmusicMultiPageMenuRendererHost ytd-active-account-header-renderer {
          border-color: var(--ts-ruler-secondary-color) !important;
        }
      }

      [pear-section-hidden] {
        display: none !important;
      }

      .header-group > .pear-hide-section {
        align-self: flex-end;
        flex: none;
        box-sizing: border-box;
        width: 36px;
        height: 36px;
        padding: 8px;
        border: 1px solid var(--ts-ruler-secondary-color, var(--ytmusic-divider, rgba(255, 255, 255, 0.2)));
        border-radius: 50%;
        color: var(--ytmusic-text-primary, #fff);
        --yt-icon-button-icon-width: 18px;
        --yt-icon-button-icon-height: 18px;
      }

      /* Same 16px spacing as between YouTube's own arrow buttons */
      .header-group > .pear-hide-section + .button-group {
        margin-left: -8px;
      }

      ytmusic-search-box {
        max-width: 240px !important;
        position: absolute !important;
        right: 0px !important;
        left: auto !important;
        margin-right: 5px !important;
      }

      ytmusic-fullbleed-thumbnail-renderer,
      ytmusic-fullbleed-header-renderer::before,
      ytmusic-player-page::before,
      ytmusic-app-layout::before {
        display: none !important;
      }

      #player-bar-background {
        display: none !important;
      }
    `);

    mainWindow.webContents.insertCSS(`
      ytmusic-nav-bar .center-content {
        all: unset !important;
        display: contents !important;
      }
    `);

    /* ---------- fix placeholder ---------- */
    mainWindow.webContents.executeJavaScript(`
      const fixPlaceholder = () => {
        const input = document.querySelector('ytmusic-search-box input');
        if (input) {
          input.setAttribute('placeholder', 'Search');
        } else {
          setTimeout(fixPlaceholder, 300);
        }
      };
      fixPlaceholder();
    `);

    /* ---------- FLOATING PLAYER BAR ---------- */
    mainWindow.webContents.executeJavaScript(`
      const styleEl = document.createElement('style');
      styleEl.id = 'floating-player-style';
      document.head.appendChild(styleEl);

      styleEl.textContent = \`
        ytmusic-player-bar {
          position: fixed !important;
          bottom: 20px !important;
          /* Always starts right of the sidebar, so it never covers the account button */
          left: calc(var(--ytmusic-guide-width) + 27px) !important;
          right: 0px !important;
          max-width: calc(100% - var(--ytmusic-guide-width) - 37px);
          /* ThemeSong's player bar colour when it is active, otherwise the sidebar's colour */
          background: var(--ts-playerbar-color, var(--ytmusic-background, #030303)) !important;
          color: var(--ytmusic-text-primary, #fff);
          border-radius: 10px;
          padding: 6px 12px;
          display: flex !important;
          align-items: center;
          justify-content: space-between;
          backdrop-filter: blur(16px);
          -webkit-backdrop-filter: blur(16px);
          box-shadow: 0 2px 12px rgba(0,0,0,0.3);
          z-index: 9999;
          box-sizing: border-box;
        }

        #left-controls,
        .middle-controls,
        #right-controls {
          display: flex !important;
          align-items: center;
          justify-content: center;
          padding: 0 8px;
        }

        /* Let the song info take the free space instead of being squeezed out */
        ytmusic-player-bar #left-controls,
        ytmusic-player-bar #right-controls {
          flex: 0 0 auto !important;
          width: auto !important;
        }

        /* The volume slider is invisible until hovered but still reserves its width */
        ytmusic-player-bar #right-controls:not(:hover):not(:focus-within) #volume-slider {
          width: 0 !important;
          min-width: 0 !important;
          overflow: hidden !important;
        }

        ytmusic-player-bar .middle-controls {
          flex: 1 1 0 !important;
          min-width: 0 !important;
        }

        .middle-controls {
          border-left: 1px solid rgba(255,255,255,0.2);
          border-right: 1px solid rgba(255,255,255,0.2);
        }

        /* Run the page behind the floating bar, but end its content above it (bar height + 20px gap) */
        ytmusic-app-layout:not([is-mweb-modernization-enabled]):not([player-fullscreened]) > ytmusic-player-page {
          box-sizing: border-box !important;
          height: calc(100vh - var(--ytmusic-nav-bar-height)) !important;
          padding-bottom: calc(var(--ytmusic-player-bar-height) + 20px) !important;
        }
      \`;
    `);

    /* ---------- DRAG REGION ---------- */
    mainWindow.webContents.executeJavaScript(`
      const drag = document.createElement('div');
      drag.style.position = 'fixed';
      drag.style.top = '0';
      drag.style.left = '264px';
      drag.style.right = '264px';
      drag.style.height = '64px';
      drag.style.webkitAppRegion = 'drag';
      drag.style.zIndex = '9999';
      document.body.appendChild(drag);
    `);

    applyAppFont();

    /* ---------- SYNCED LYRICS ---------- */
    mainWindow.webContents.insertCSS(fs.readFileSync(path.join(__dirname, 'lyrics', 'style.css'), 'utf8'));
    mainWindow.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, 'lyrics', 'page.js'), 'utf8'));

    /* ---------- HIDE SECTIONS ---------- */
    mainWindow.webContents.executeJavaScript(`
      (async function() {
        if (window.__pearSectionsReady || !window.pearSections) return;
        window.__pearSectionsReady = true;

        const SHELVES = 'ytmusic-carousel-shelf-renderer, ytmusic-immersive-carousel-shelf-renderer';
        let hidden = new Set(await window.pearSections.getHidden());
        let lastReport = '';
        let queued = false;

        // Built node by node: YouTube enforces Trusted Types, so innerHTML throws
        function createHideIcon() {
          const ns = 'http://www.w3.org/2000/svg';
          const svg = document.createElementNS(ns, 'svg');
          const attrs = { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' };
          for (const [name, value] of Object.entries(attrs)) svg.setAttribute(name, value);
          svg.style.cssText = 'display: block; pointer-events: none;';
          for (const d of [
            'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z',
            'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
            'M4 4l16 16'
          ]) {
            const path = document.createElementNS(ns, 'path');
            path.setAttribute('d', d);
            svg.appendChild(path);
          }
          return svg;
        }

        const textOf = (el) => (el?.textContent || '').trim();

        function describe(shelf) {
          const header = shelf.querySelector('.header-group');
          const title = textOf(header?.querySelector('.title'));
          if (!title) return null;
          const strapline = textOf(header.querySelector('.strapline'));
          const section = {
            key: [location.pathname, strapline, title].join('|'),
            label: strapline ? title + ' (' + strapline + ')' : title
          };
          // "Similar to <artist>" changes artist daily, so treat those sections as one group
          if (strapline && linksToArtist(shelf, header)) {
            const kind = strapline[0].toUpperCase() + strapline.slice(1).toLowerCase();
            section.group = {
              key: [location.pathname, strapline.toLowerCase(), '*'].join('|'),
              label: 'All "' + kind + ' ..." sections'
            };
          }
          return section;
        }

        function linksToArtist(shelf, header) {
          const basic = shelf.data?.header?.musicCarouselShelfBasicHeaderRenderer;
          const browse = basic?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint;
          const pageType = browse?.browseEndpointContextSupportedConfigs?.browseEndpointContextMusicConfig?.pageType;
          return pageType === 'MUSIC_PAGE_TYPE_ARTIST' || !!header.querySelector('.title a[href*="channel/"]');
        }

        const isHidden = (section) =>
          hidden.has(section.key) || (!!section.group && hidden.has(section.group.key));

        function addButton(shelf, section) {
          const header = shelf.querySelector('.header-group');
          if (!header) return;

          const tooltip = section.group ? 'Hide ' + section.group.label.replace('All', 'all') : 'Hide this section';
          const existing = header.querySelector('.pear-hide-section');
          if (existing) {
            if (existing.title !== tooltip) {
              existing.title = tooltip;
              existing.setAttribute('aria-label', tooltip);
            }
            return;
          }

          const btn = document.createElement('yt-icon-button');
          btn.className = 'pear-hide-section';
          btn.title = tooltip;
          btn.setAttribute('aria-label', tooltip);
          btn.appendChild(createHideIcon());
          btn.addEventListener('click', () => {
            const section = describe(shelf);
            if (section) window.pearSections.hide(section.group || section);
          });
          header.insertBefore(btn, header.querySelector(':scope > .button-group'));
        }

        // YouTube reuses shelf elements between pages, so always decide from the current heading
        function update() {
          queued = false;
          const sections = new Map();
          document.querySelectorAll(SHELVES).forEach(shelf => {
            if (!shelf.parentElement?.offsetParent) return; // belongs to a page that isn't showing
            const section = describe(shelf);
            shelf.toggleAttribute('pear-section-hidden', !!section && isHidden(section));
            if (!section) return;
            addButton(shelf, section);
            sections.set(section.key, section);
          });

          const report = JSON.stringify([...sections.values()]);
          if (report !== lastReport) {
            lastReport = report;
            window.pearSections.report([...sections.values()]);
          }
        }

        function queueUpdate() {
          if (queued) return;
          queued = true;
          setTimeout(update, 100);
        }

        window.pearSections.onChange(keys => {
          hidden = new Set(keys);
          update();
        });
        new MutationObserver(queueUpdate).observe(document.body, { childList: true, characterData: true, subtree: true });
        window.addEventListener('yt-navigate-finish', queueUpdate);
        window.addEventListener('popstate', queueUpdate);
        update();

        // YouTube only loads more home sections on scroll. Load them in the background
        // instead, one batch at a time, so the Sections menu lists all of them.
        const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        const homeList = () => location.pathname === '/'
          ? [...document.querySelectorAll('ytmusic-section-list-renderer')].find(el => el.offsetParent)
          : null;

        async function loadAllHomeSections() {
          for (let batch = 0; batch < 20; batch++) {
            const list = homeList();
            const more = list?.querySelector(':scope > #continuations yt-next-continuation');
            if (typeof more?.trigger !== 'function') return;

            const contents = list.querySelector(':scope > #contents');
            const before = contents.childElementCount;
            more.trigger();
            for (let i = 0; i < 20 && contents.childElementCount === before; i++) await sleep(500);
            if (contents.childElementCount === before) return; // nothing came back, don't keep asking
            await sleep(1000);
          }
        }
        setTimeout(loadAllHomeSections, 3000);
      })();
    `);

    // ═══════════════════════════════════════════════════════════
    //  Windows / Linux only — inject macOS-style traffic lights + Menu
    // ═══════════════════════════════════════════════════════════
    if (!isMac) {
      mainWindow.webContents.insertCSS(`
        #pear-traffic-lights {
          position: fixed;
          top: 23px;
          left: 15px;
          display: flex;
          gap: 8px;
          z-index: 99999;
          -webkit-app-region: no-drag;
        }

        .pear-tl-btn {
          width: 12px;
          height: 12px;
          border-radius: 50%;
          border: none;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 8px;
          font-weight: 900;
          line-height: 1;
          color: transparent;
          padding: 0;
          transition: filter 0.1s ease;
          position: relative;
        }

        #pear-tl-close    { background: #ff5f57; }
        #pear-tl-minimize { background: #febc2e; }
        #pear-tl-maximize { background: #28c840; }

        #pear-traffic-lights:hover .pear-tl-btn {
          color: rgba(0, 0, 0, 0.55);
        }

        .pear-tl-btn:hover { filter: brightness(0.88); }
        .pear-tl-btn:active { filter: brightness(0.72); }

        #pear-tl-close::after    { content: '✕'; }
        #pear-tl-minimize::after { content: '−'; }
        #pear-tl-maximize::after { content: attr(data-symbol); }

        /* --- MENU BUTTON: right edge of the sidebar, the account button has the left --- */
        #pear-bottom-menu {
          position: fixed;
          bottom: 15px;
          left: 169px;
          width: 32px;
          height: 32px;
          border-radius: 50%;
          background: rgba(150, 150, 150, 0.3);
          border: none;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          color: var(--ytmusic-text-primary, #fff);
          font-size: 16px;
          z-index: 99999;
          -webkit-app-region: no-drag;
          transition: all 0.2s ease;
        }
        
        #pear-bottom-menu:hover {
          background: rgba(150, 150, 150, 0.6);
        }

        /* Icon-only sidebar: no room side by side, so stack it above the account button */
        body:has(ytmusic-app[guide-collapsed]) #pear-bottom-menu {
          left: 20px;
          bottom: 58px;
        }

        /* No sidebar at all: sit above the player bar */
        @media (max-width: 615px) {
          body #pear-bottom-menu {
            left: 20px !important;
            bottom: 104px !important;
          }
        }
        
        #pear-bottom-menu::after {
          content: '☰';
        }
      `);

      mainWindow.webContents.executeJavaScript(`
        (function() {
          // 1. Setup the Traffic Lights (Top Left)
          const bar = document.createElement('div');
          bar.id = 'pear-traffic-lights';

          function makeBtn(id, label) {
            const b = document.createElement('button');
            b.id = id;
            b.className = 'pear-tl-btn';
            b.title = label;
            b.setAttribute('data-symbol', '+');
            bar.appendChild(b);
            return b;
          }

          const closeBtn    = makeBtn('pear-tl-close',    'Close');
          const minimizeBtn = makeBtn('pear-tl-minimize', 'Minimize');
          const maximizeBtn = makeBtn('pear-tl-maximize', 'Maximize / Restore');

          closeBtn.addEventListener('click',    () => window.pearWindowControls.close());
          minimizeBtn.addEventListener('click', () => window.pearWindowControls.minimize());
          maximizeBtn.addEventListener('click', () => window.pearWindowControls.maximize());

          window.pearWindowControls.isMaximized((isMax) => {
            maximizeBtn.setAttribute('data-symbol', isMax ? '⤡' : '+');
          });

          document.body.appendChild(bar);

          // 2. Setup the Menu Button (Bottom Left)
          const menuBtn = document.createElement('button');
          menuBtn.id = 'pear-bottom-menu';
          menuBtn.title = 'Menu';
          menuBtn.addEventListener('click', () => window.pearWindowControls.menu());
          
          document.body.appendChild(menuBtn);
        })();
      `);
    }
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
