// ═══════════════════════════════════════════════════════
// AITM — Preload Script (IPC Bridge)
// ═══════════════════════════════════════════════════════
// This script runs in a special sandboxed context between
// Electron's main process (Node.js) and your renderer
// (the HTML/CSS/JS UI). It exposes a safe, limited API
// on `window.aitm` that your app.js can call.
//
// This is the bridge that makes the custom titlebar
// buttons (minimize, maximize, close) actually work.
// ═══════════════════════════════════════════════════════

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('aitm', {
  // Window controls — called by the titlebar buttons in index.html
  minimize:    () => ipcRenderer.send('window:minimize'),
  maximize:    () => ipcRenderer.send('window:maximize'),
  close:       () => ipcRenderer.send('window:close'),

  // Open URLs in the system browser (for the "Quick Links" in config panel)
  openExternal: (url) => ipcRenderer.send('shell:openExternal', url),
});
