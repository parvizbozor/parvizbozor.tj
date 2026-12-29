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

// ---------------------------------------------------------------------------
// Города.
//
// Файл kitobkhona — это в основном кишлаки и махалли (2801 точка), и в нём
// не хватает нескольких крупных городов (например, Хуҷанда), а часть названий
// записана по-русски («Куляб», «Хорог», «Вахдат»). Для выбора адреса города
// важнее всего, поэтому здесь:
//   • канонические таджикские названия;
//   • координаты берём ИЗ kitobkhona, если город там есть (alias);
//   • если города в kitobkhona нет — координаты из открытых данных (OSM),
//     точность ~1 км, для расстояния до филиала этого достаточно.
// ---------------------------------------------------------------------------

const MAJOR_CITIES = [
  { name: 'Душанбе', region: 'Шаҳри Душанбе', alias: ['Душанбе'], lat: 38.5598, lon: 68.787 },
  { name: 'Хуҷанд', region: 'Вилояти Суғд', alias: ['Хуҷанд', 'Худжанд'], lat: 40.2833, lon: 69.6333 },
  { name: 'Бохтар', region: 'Вилояти Хатлон', alias: ['Бохтар'], lat: 37.8364, lon: 68.7776 },
  { name: 'Кӯлоб', region: 'Вилояти Хатлон', alias: ['Кӯлоб', 'Куляб'], lat: 37.9119, lon: 69.7803 },
  { name: 'Истаравшан', region: 'Вилояти Суғд', alias: ['Истаравшан', 'Ура-Тюбе'], lat: 39.9136, lon: 69.0031 },
  { name: 'Исфара', region: 'Вилояти Суғд', alias: ['Исфара'], lat: 40.1264, lon: 70.6253 },
  { name: 'Конибодом', region: 'Вилояти Суғд', alias: ['Конибодом', 'Канибадам'], lat: 40.2941, lon: 70.4312 },
  { name: 'Панҷакент', region: 'Вилояти Суғд', alias: ['Панҷакент', 'Пенджикент'], lat: 39.4952, lon: 67.6093 },
  { name: 'Турсунзода', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Турсунзода'], lat: 38.5103, lon: 68.58 },
  { name: 'Ваҳдат', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Ваҳдат', 'Вахдат'], lat: 38.5563, lon: 69.0135 },
  { name: 'Ҳисор', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Ҳисор', 'Гиссар'], lat: 38.525, lon: 68.5512 },
  { name: 'Роғун', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Роғун'], lat: 38.7826, lon: 69.8708 },
  { name: 'Норак', region: 'Вилояти Хатлон', alias: ['Норак', 'Нурек'], lat: 38.3892, lon: 69.3227 },
  { name: 'Хоруғ', region: 'ВМКБ', alias: ['Хоруғ', 'Хорог'], lat: 37.4904, lon: 71.5534 },
  { name: 'Ишкошим', region: 'ВМКБ', alias: ['Ишкошим'], lat: 36.7289, lon: 71.6144 },
  { name: 'Мурғоб', region: 'ВМКБ', alias: ['Мурғоб'], lat: 38.1702, lon: 73.9667 },
  { name: 'Ванҷ', region: 'ВМКБ', alias: ['Ванҷ'], lat: 38.3708, lon: 71.4547 },
  { name: 'Рӯшон', region: 'ВМКБ', alias: ['Рӯшон'], lat: 37.9449, lon: 71.5575 },
  { name: 'Данғара', region: 'Вилояти Хатлон', alias: ['Данғара'], lat: 38.0958, lon: 69.34 },
  { name: 'Вахш', region: 'Вилояти Хатлон', alias: ['Вахш'], lat: 37.7149, lon: 68.8346 },
  { name: 'Фархор', region: 'Вилояти Хатлон', alias: ['Фархор'], lat: 37.4922, lon: 69.4036 },
  { name: 'Шаҳритус', region: 'Вилояти Хатлон', alias: ['Шаҳритус'], lat: 37.2621, lon: 68.1385 },
  { name: 'Ёвон', region: 'Вилояти Хатлон', alias: ['Ёвон'], lat: 38.3141, lon: 69.0378 },
  { name: 'Рашт', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Рашт'], lat: 39.0287, lon: 70.3745 },
  { name: 'Варзоб', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Варзоб'], lat: 38.7737, lon: 68.8178 },
  { name: 'Шаҳринав', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Шаҳринав'], lat: 38.5709, lon: 68.335 },
  { name: 'Файзобод', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Файзобод'], lat: 38.5506, lon: 69.3194 },
  { name: 'Ҷиргатол', region: 'Ноҳияҳои тобеи ҷумҳурӣ', alias: ['Ҷиргатол', 'Ҷирғатол'], lat: 39.2197, lon: 71.1916 },
  { name: 'Мастчоҳ', region: 'Вилояти Суғд', alias: ['Мастчоҳ'], lat: 40.3681, lon: 69.3253 },
  { name: 'Ғончӣ', region: 'Вилояти Суғд', alias: ['Ғончӣ', 'Ғончи'], lat: 39.9624, lon: 69.1297 },
  { name: 'Шаҳристон', region: 'Вилояти Суғд', alias: ['Шаҳристон'], lat: 39.7745, lon: 68.8093 },
]

/** Та же нормализация, что в src/lib/locations.ts: Хуҷанд == Худжанд. */
const normName = (value) =>
  clean(value)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/ӣ/g, 'и')
    .replace(/ӯ/g, 'у')
    .replace(/ҳ/g, 'х')
    .replace(/қ/g, 'к')
    .replace(/ғ/g, 'г')
    .replace(/ҷ/g, 'дж')
    .replace(/[ъь’‘']/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const regions = raw.regions.map((region) => ({
  name: clean(region.name),
  districts: (region.districts || []).map((district) => ({
    name: clean(district.name),
    jamoats: (district.jamoats || []).map((jamoat) => clean(jamoat.name)).filter(Boolean),
  })),
}))

const round5 = (value) => Number(Number(value).toFixed(5))

const base = raw.settlements
  .filter((s) => s && s.name && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lon)))
  .map((s) => ({ name: clean(s.name), region: clean(s.region), lat: round5(s.lat), lon: round5(s.lon), city: 0 }))

// Города: берём координаты из kitobkhona (по alias), иначе — из открытых данных.
const cityByName = new Map()
for (const city of MAJOR_CITIES) {
  for (const alias of city.alias) {
    const found = base.find((s) => normName(s.name) === normName(alias) && normName(s.region) === normName(city.region))
    if (found) {
      found.name = city.name
      found.city = 1
      cityByName.set(normName(city.name), found)
      break
    }
  }
  if (!cityByName.has(normName(city.name))) {
    const created = { name: city.name, region: city.region, lat: round5(city.lat), lon: round5(city.lon), city: 1 }
    base.push(created)
    cityByName.set(normName(city.name), created)
  }
}

// Убираем дубли (одинаковое название в одном регионе) и сортируем:
// внутри региона сначала города, потом остальные по алфавиту.
const seen = new Set()
const settlements = base
  .filter((s) => {
    const key = `${normName(s.region)}|${normName(s.name)}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  .sort(
    (a, b) =>
      a.region.localeCompare(b.region, 'ru') ||
      b.city - a.city ||
      a.name.localeCompare(b.name, 'ru'),
  )
  .map((s) => [s.name, s.region, s.lat, s.lon, s.city])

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
