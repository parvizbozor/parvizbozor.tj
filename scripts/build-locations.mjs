#!/usr/bin/env node
// BozorTJ · сборка справочника адресов Таджикистана.
//
// Источник — готовый проект kitobkhona (как просил Парвиз):
//   https://github.com/sharipovip/kitobkhona
//   файл: data/tajikistan_locations_full.json
//   (5 регионов, районы и джамоаты, 2801 населённый пункт с координатами)
//
// Скрипт делает компактный файл public/locations.json:
//   {
//     version, source, generated,
//     regions:     [{ name, districts: [{ name, jamoats: [name] }] }],
//     settlements: [[name, region, lat, lon]]     // массив массивов — меньше вес
//   }
// Адрес не хранится в базе: это справочник, он не меняется. Координаты филиалов
// магазинов лежат в таблице stores, расстояние считается по ним.
//
// Запуск:
//   git clone --depth 1 https://github.com/sharipovip/kitobkhona.git /tmp/kitobkhona
//   node scripts/build-locations.mjs /tmp/kitobkhona/data/tajikistan_locations_full.json
//
// Или без аргумента — берёт путь из KITOBKHONA_LOCATIONS.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const sourcePath = process.argv[2] || process.env.KITOBKHONA_LOCATIONS || ''
if (!sourcePath) {
  console.error('Укажи путь к tajikistan_locations_full.json из kitobkhona')
  process.exit(1)
}

const raw = JSON.parse(readFileSync(sourcePath, 'utf8'))
if (!Array.isArray(raw.regions) || !Array.isArray(raw.settlements)) {
  console.error('Неожиданный формат файла kitobkhona')
  process.exit(1)
}

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()

const regions = raw.regions.map((region) => ({
  name: clean(region.name),
  districts: (region.districts || []).map((district) => ({
    name: clean(district.name),
    jamoats: (district.jamoats || []).map((jamoat) => clean(jamoat.name)).filter(Boolean),
  })),
}))

const settlements = raw.settlements
  .filter((s) => s && s.name && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lon)))
  .map((s) => [clean(s.name), clean(s.region), Number(Number(s.lat).toFixed(5)), Number(Number(s.lon).toFixed(5))])
  .sort((a, b) => a[1].localeCompare(b[1], 'ru') || a[0].localeCompare(b[0], 'ru'))

const districtsTotal = regions.reduce((sum, r) => sum + r.districts.length, 0)
const jamoatsTotal = regions.reduce((sum, r) => sum + r.districts.reduce((n, d) => n + d.jamoats.length, 0), 0)

const out = {
  version: String(raw.version || ''),
  source: 'https://github.com/sharipovip/kitobkhona · data/tajikistan_locations_full.json',
  generated: new Date().toISOString().slice(0, 10),
  counts: { regions: regions.length, districts: districtsTotal, jamoats: jamoatsTotal, settlements: settlements.length },
  regions,
  settlements,
}

const target = 'public/locations.json'
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, JSON.stringify(out))

const kb = (JSON.stringify(out).length / 1024).toFixed(0)
console.log(`✅ ${target}: ${out.counts.regions} регионов, ${out.counts.districts} районов, ${out.counts.jamoats} джамоатов, ${out.counts.settlements} нас. пунктов — ${kb} КБ`)
