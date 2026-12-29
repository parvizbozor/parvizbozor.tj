'use strict';
// Сборка EXE БЕЗ цифровой подписи (для распространения напрямую).
//
// Подпись стоит денег (сертификат) и нужна в основном для «умного экрана»
// Windows. Как и в Smart Maktab, публикуем неподписанную сборку и честно
// предупреждаем об этом в приложении. Когда появится сертификат — включается
// builder.cjs (подписанная сборка), менять код приложения не нужно.

const version = process.env.BOZOR_RELEASE_VERSION;
if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version ?? '')) {
  throw new Error('BOZOR_RELEASE_VERSION must be a stable SemVer X.Y.Z');
}

module.exports = {
  appId: 'tj.bozortj.app',
  productName: 'BozorTJ',
  forceCodeSigning: false,
  extraMetadata: { version, bozorCommit: (process.env.GITHUB_SHA || '').trim() },
  directories: { output: 'unsigned-release' },
  files: ['main.cjs', 'preload.cjs', 'offline.html', 'icon.png'],
  win: {
    target: ['nsis'],
    icon: 'icon.png',
    signExecutable: false,
    artifactName: 'BozorTJ-${version}-Windows-${arch}.exe',
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'BozorTJ',
    artifactName: 'BozorTJ-${version}-Windows-${arch}.exe',
  },
};
