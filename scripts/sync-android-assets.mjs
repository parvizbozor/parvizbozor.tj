#!/usr/bin/env node
// Кладёт собранный сайт (dist/) внутрь APK: native/android/app/src/main/assets/www
//
// Зачем: приложение открывается мгновенно даже без интернета — оболочка уже
// внутри APK, а данные подтягиваются из Supabase, когда сеть есть. Если сайт
// недоступен (нет сети), MainActivity показывает именно эту копию.
//
// Запуск: node scripts/sync-android-assets.mjs   (после npm run build)

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const from = resolve(root, 'dist')
const to = resolve(root, 'native/android/app/src/main/assets/www')

if (!existsSync(from)) {
  console.error('dist/ не найден — сначала выполните npm run build')
  process.exit(1)
}

rmSync(to, { recursive: true, force: true })
mkdirSync(to, { recursive: true })
cpSync(from, to, { recursive: true })

// Версия сборки — по ней приложение понимает, что сайт обновился.
const pkg = JSON.parse((await import('node:fs')).readFileSync(resolve(root, 'package.json'), 'utf8'))
writeFileSync(resolve(to, 'version.json'), JSON.stringify({ version: pkg.version || '0.0.0', builtAt: new Date().toISOString() }))

console.log(`✓ assets/www обновлён: ${to}`)