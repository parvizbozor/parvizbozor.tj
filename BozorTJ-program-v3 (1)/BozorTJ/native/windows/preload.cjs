'use strict';
// Preload для BozorTJ Windows (пустой — приложение веб-based, интерфейс в браузере внутри Electron).
// Можно добавлять secure bridge здесь, если понадобится нативный код.
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('bozortj', {
  platform: process.platform,
  isDesktop: true,
});
