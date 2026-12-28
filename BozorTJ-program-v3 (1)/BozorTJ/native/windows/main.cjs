'use strict';
// Электрон-обёртка BozorTJ (адаптация Smart Maktab).
// Запускает веб-приложение BozorTJ с GitHub Pages.
const { app, BrowserWindow, shell } = require('electron');
const path = require('node:path');

// --- Подставьте свой хостинг GitHub Pages ---
// Формат: https://<owner>.github.io/<repo>/
const LIVE_HOST = 'bozortj.github.io';            // ← ваш GitHub Pages хост
const LIVE_ORIGIN = `https://${LIVE_HOST}`;
const LIVE_HOME = `${LIVE_ORIGIN}/BozorTJ/`;      // ← путь к приложению на Pages

function own(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:'
      && u.hostname === LIVE_HOST
      && !u.port
      && !u.username
      && !u.password
      && (u.pathname === '/BozorTJ' || u.pathname.startsWith('/BozorTJ/'));
  } catch { return false; }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    title: 'BozorTJ',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs') },
  });
  win.loadURL(LIVE_HOME);

  // Открывать внешние ссылки в браузере, не внутри приложения
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (own(url) || url.startsWith(LIVE_ORIGIN)) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
