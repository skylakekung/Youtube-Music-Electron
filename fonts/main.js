// Font settings shared by the app and the lyrics, and the window for picking an installed font.
// A font setting is a keyword ('youtube', 'system', ...) or 'font:<family name>'.
const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');

const PREFIX = 'font:';
const familyOf = (value) => typeof value === 'string' && value.startsWith(PREFIX) ? value.slice(PREFIX.length) : null;

// The name ends up in CSS, so refuse anything that could break out of a quoted string
const isFamily = (name) => typeof name === 'string' && /^[^"\\<>{};\p{Cc}]{1,100}$/u.test(name);
const isFontSetting = (value, keywords) => keywords.includes(value) || isFamily(familyOf(value));

// CSS font-family for a setting, or null to leave YouTube's fonts alone
function fontStack(value) {
  if (value === 'system') return 'system-ui, sans-serif';
  const family = familyOf(value);
  return isFamily(family) ? `"${family}", system-ui, sans-serif` : null;
}

let picker = null;
let pickerTarget = null;

const isPicker = (event) => !!picker && event.sender === picker.webContents;

ipcMain.handle('pear-font-picker-current', (event) => isPicker(event) ? familyOf(pickerTarget.current()) : null);
ipcMain.on('pear-font-picker-choose', (event, name) => {
  if (isPicker(event) && isFamily(name)) pickerTarget.choose(PREFIX + name);
});

// target: { title, current(), choose(setting) }
function openFontPicker(parent, target) {
  pickerTarget = target;
  if (!picker) {
    picker = new BrowserWindow({
      parent,
      width: 400,
      height: 560,
      minWidth: 280,
      minHeight: 300,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, 'picker-preload.js')
      }
    });
    picker.removeMenu?.();
    picker.on('closed', () => { picker = null; });
    picker.on('page-title-updated', (event) => event.preventDefault());
    // Listing fonts needs a user gesture, hence the true
    picker.webContents.on('did-finish-load', () => {
      picker?.webContents.executeJavaScript('showFonts()', true)
        .catch(e => console.error('Failed to list fonts:', e));
    });
  }
  picker.setTitle(target.title);
  picker.loadFile(path.join(__dirname, 'picker.html'));
  picker.focus();
}

// Menu items for a font setting
function fontMenuItems({ value, keywords, onChoose, onPick }) {
  const family = familyOf(value);
  return [
    ...keywords.map(([keyword, label]) => ({
      label,
      type: 'radio',
      checked: value === keyword,
      click: () => onChoose(keyword)
    })),
    ...(family ? [{ label: family.replace(/&/g, '&&'), type: 'radio', checked: true }] : []),
    { type: 'separator' },
    { label: 'Choose Installed Font...', click: onPick }
  ];
}

module.exports = { isFontSetting, fontStack, openFontPicker, fontMenuItems };
