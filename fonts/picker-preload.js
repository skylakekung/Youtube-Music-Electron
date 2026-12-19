const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fontPicker', {
  current: () => ipcRenderer.invoke('pear-font-picker-current'),
  choose: (name) => ipcRenderer.send('pear-font-picker-choose', name)
});
