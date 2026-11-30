const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mr99Desktop', Object.freeze({
    retryConnection: () => ipcRenderer.invoke('mr99:retry')
}));
