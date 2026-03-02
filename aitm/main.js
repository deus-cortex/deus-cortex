// ═══════════════════════════════════════════════════════
// AITM — AI Tile Manager | Electron Main Process
// ═══════════════════════════════════════════════════════
// This is the "backend" of the Electron app. It creates
// the browser window, sets up the IPC bridge, and handles
// OS-level operations like minimize/maximize/close.
// ═══════════════════════════════════════════════════════

const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,

    // Frameless window — AITM provides its own custom titlebar
    frame: false,
    titleBarStyle: 'hidden',

    // Dark background to prevent white flash on load
    backgroundColor: '#080b0f',

    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,   // Security: renderer can't access Node directly
      nodeIntegration: false,   // Security: no require() in renderer
    }
  });

  mainWindow.loadFile('index.html');

  // Open DevTools in development (uncomment when debugging)
  // mainWindow.webContents.openDevTools();
}

// ── App lifecycle ──────────────────────────────────────
app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  // On macOS, apps stay open until Cmd+Q; on Linux/Windows, quit immediately
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  // macOS dock click re-creates window if none exist
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

// ── IPC handlers (called from preload.js bridge) ──────
// These let the renderer (your UI) control the window
// without having direct access to Node.js APIs.

ipcMain.on('window:minimize', () => mainWindow?.minimize());
ipcMain.on('window:maximize', () => {
  if (mainWindow?.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow?.maximize();
  }
});
ipcMain.on('window:close', () => mainWindow?.close());

// Open external URLs in the system browser, not inside Electron
ipcMain.on('shell:openExternal', (_event, url) => {
  shell.openExternal(url);
});
