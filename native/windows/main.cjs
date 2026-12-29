'use strict';
// BozorTJ · программа для Windows (Electron).
//
// Схема как в Smart Maktab: приложение — это окно с живым сайтом BozorTJ на
// GitHub Pages. Ничего не устанавливается в систему, кроме самого приложения;
// все данные (товары, заказы, магазины) живут в Supabase, поэтому телефон
// продавца и компьютер видят одно и то же.
//
// Что важно для работы:
//  • вход и сессия сохраняются между запусками (cookies + localStorage);
//  • внешние ссылки (GitHub Releases с EXE/APK, Google Drive, Supabase) —
//    открываются в обычном браузере;
//  • скачанные файлы складываются в «Загрузки», и программа предлагает
//    открыть папку;
//  • окно одно: повторный запуск поднимает уже открытое.

const { app, BrowserWindow, Menu, dialog, shell, session, screen } = require('electron');
const path = require('node:path');

// --- Наш сайт (GitHub Pages) ---
const LIVE_HOST = 'parvizbozor.github.io';
const LIVE_ORIGIN = `https://${LIVE_HOST}`;
const LIVE_PATH = '/parvizbozor.tj/';
const LIVE_HOME = `${LIVE_ORIGIN}${LIVE_PATH}`;

let win = null;

/** Своя ли это страница BozorTJ (только наш репозиторий на Pages). */
function own(url) {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      u.hostname === LIVE_HOST &&
      !u.port &&
      !u.username &&
      !u.password &&
      (u.pathname === LIVE_PATH.slice(0, -1) || u.pathname.startsWith(LIVE_PATH))
    );
  } catch {
    return false;
  }
}

function openOutside(url) {
  try {
    shell.openExternal(url);
  } catch {
    /* нет системного браузера — молча игнорируем */
  }
}

function createWindow() {
  const { width: screenW, height: screenH } = screen.getPrimaryDisplay().workAreaSize;

  win = new BrowserWindow({
    width: Math.min(1180, Math.round(screenW * 0.92)),
    height: Math.min(820, Math.round(screenH * 0.92)),
    minWidth: 360,
    minHeight: 560,
    title: 'BozorTJ',
    backgroundColor: '#060a14',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  });

  Menu.setApplicationMenu(null);

  // Кэш Electron включён по умолчанию (папка Cache в профиле приложения):
  // картинки и стили не скачиваются заново, второй запуск заметно быстрее.
  // Масштаб под экран: на маленьких экранах интерфейс остаётся читаемым.
  win.webContents.on('did-finish-load', () => {
    const { width } = screen.getPrimaryDisplay().workAreaSize;
    const factor = width < 1280 ? 0.9 : 1;
    win.webContents.setZoomFactor(factor);
  });

  win.loadURL(LIVE_HOME);

  // Показываем окно только когда страница готова — без белой вспышки.
  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });

  // Внутри программы — только наш сайт; всё остальное в браузер.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (own(url)) {
      win.loadURL(url);
      return { action: 'deny' };
    }
    openOutside(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (own(url)) return;
    event.preventDefault();
    openOutside(url);
  });

  // Файл запросили скачать — качаем в «Загрузки» и предлагаем открыть папку.
  win.webContents.session.on('will-download', (event, item) => {
    const target = path.join(app.getPath('downloads'), item.getFilename());
    item.setSavePath(target);
    item.once('done', (_e, state) => {
      if (state !== 'completed') return;
      dialog
        .showMessageBox(win, {
          type: 'info',
          title: 'Загрузка готова',
          message: `Файл сохранён:\n${target}`,
          buttons: ['Открыть папку', 'Закрыть'],
          defaultId: 0,
          cancelId: 1,
        })
        .then((res) => {
          if (res.response === 0) shell.showItemInFolder(target);
        })
        .catch(() => {});
    });
  });

  win.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = ERR_ABORTED, это норма при переходах
    win.loadFile(path.join(__dirname, 'offline.html'));
  });

  win.on('closed', () => {
    win = null;
  });
}

// Одно окно на систему: повторный запуск поднимает уже открытое.
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(() => {
    // Никаких камер/микрофонов/геолокации — сайту они не нужны.
    session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
