// BozorTJ · справочник адресов Таджикистана.
//
// Данные — `public/locations.json`, собранные скриптом
// `scripts/build-locations.mjs` из проекта kitobkhona (data/tajikistan_locations_full.json):
//   5 регионов · 65 районов · 427 джамоатов · 2801 населённый пункт с координатами.
//
// Файл грузится ЛЕНИВО (один раз, по первому открытию выбора адреса) и кешируется
// в памяти и в localStorage — в JS-бандл справочник не попадает.
//
// Модуль без DOM-зависимостей на этапе импорта: чистые функции используются
// в приложении и проверяются обычным Node (scripts/test-registration.mjs).

export const LOCATIONS_URL = './locations.json'
const CACHE_KEY = 'bozortj.locations.v2'

/** Точка из справочника: [название, регион, широта, долгота, это_город?]. */
export type SettlementTuple = [string, string, number, number, number?]

export interface District {
  name: string
  jamoats: string[]
}

export interface Region {
  name: string
  districts: District[]
}

export interface LocationsData {
  version: string
  source: string
  generated: string
  counts: { regions: number; districts: number; jamoats: number; settlements: number }
  regions: Region[]
  settlements: SettlementTuple[]
}

export interface Settlement {
  name: string
  region: string
  lat: number
  lon: number
  /** Крупный город — показываем выше кишлаков. */
  city: boolean
}

/** Адрес, который собирает покупатель. */
export interface AddressValue {
  region: string
  district: string
  settlement: string
  lat?: number | null
  lon?: number | null
  /** Улица, дом, квартира, ориентир. */
  street?: string
}

let cache: LocationsData | null = null
let pending: Promise<LocationsData | null> | null = null

/** Проверка формы данных (пригодится и в тестах, и при чтении localStorage). */
export function isLocationsData(value: unknown): value is LocationsData {
  const data = value as LocationsData | null
  return !!data && Array.isArray(data.regions) && Array.isArray(data.settlements) && data.settlements.length > 0
}

/** Загрузка справочника: память → localStorage → сеть. Никогда не бросает. */
export async function loadLocations(): Promise<LocationsData | null> {
  if (cache) return cache
  if (pending) return pending

  pending = (async () => {
    // 1. Кеш в браузере
    try {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(CACHE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (isLocationsData(parsed)) {
          cache = parsed
          return cache
        }
      }
    } catch {
      /* битый кеш — просто грузим заново */
    }

    // 2. Сеть
    try {
      if (typeof fetch !== 'function') return null
      const res = await fetch(LOCATIONS_URL)
      if (!res.ok) return null
      const data = await res.json()
      if (!isLocationsData(data)) return null
      cache = data
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(CACHE_KEY, JSON.stringify(data))
      } catch {
        /* не поместилось в кеш — не страшно */
      }
      return cache
    } catch {
      return null
    }
  })()

  const result = await pending
  pending = null
  return result
}

/** Для тестов и «сброса» после выхода. */
export function resetLocationsCache(): void {
  cache = null
  pending = null
}

export function toSettlement(t: SettlementTuple): Settlement {
  return {
    name: String(t[0] ?? ''),
    region: String(t[1] ?? ''),
    lat: Number(t[2]),
    lon: Number(t[3]),
    city: Number(t[4] ?? 0) === 1,
  }
}

export function settlements(data: LocationsData | null): Settlement[] {
  return data ? data.settlements.map(toSettlement) : []
}

export function regionNames(data: LocationsData | null): string[] {
  return data ? data.regions.map((r) => r.name) : []
}

export function districtsOf(data: LocationsData | null, region: string): District[] {
  return data?.regions.find((r) => r.name === region)?.districts ?? []
}

/**
 * Приводит строку к «поисковому» виду, чтобы таджикское написание совпадало
 * с русской раскладкой: Хуҷанд → худжанд, Шаҳри → шахри, Хӯҷа → худжа…
 * (люди набирают и «Худжанд», и «Хуҷанд» — оба должны находить одно и то же).
 */
export function normalizeQuery(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/ӣ/g, 'и')
    .replace(/ӯ/g, 'у')
    .replace(/ҳ/g, 'х')
    .replace(/қ/g, 'к')
    .replace(/ғ/g, 'г')
    .replace(/ҷ/g, 'дж')
    .replace(/[ъь]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Поиск населённых пунктов по названию и региону. */
export function searchSettlements(data: LocationsData | null, query: string, limit = 60): Settlement[] {
  const list = settlements(data)
  const q = normalizeQuery(query)
  if (!q) return list.slice(0, limit)
  const starts: Settlement[] = []
  const contains: Settlement[] = []
  for (const s of list) {
    const name = normalizeQuery(s.name)
    const region = normalizeQuery(s.region)
    if (name.startsWith(q)) starts.push(s)
    else if (name.includes(q) || region.includes(q)) contains.push(s)
    if (starts.length >= limit && contains.length >= limit) break
  }
  // Города — выше кишлаков: адрес чаще указывают по городу.
  const weight = (s: Settlement) => (s.city ? 0 : 1)
  const byCity = (a: Settlement, b: Settlement) => weight(a) - weight(b)
  return [...starts.sort(byCity), ...contains.sort(byCity)].slice(0, limit)
}

export function inRegion(data: LocationsData | null, region: string, limit = 400): Settlement[] {
  return settlements(data)
    .filter((s) => s.region === region)
    .slice(0, limit)
}

/** Расстояние по формуле гаверсинуса, км (та же формула, что в SQL distance_km). */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number | null {
  const nums = [lat1, lon1, lat2, lon2]
  if (nums.some((n) => typeof n !== 'number' || !Number.isFinite(n))) return null
  if (lat1 === lat2 && lon1 === lon2) return 0
  const rad = (deg: number) => (deg * Math.PI) / 180
  const dLat = rad(lat2 - lat1)
  const dLon = rad(lon2 - lon1)
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2
  return Math.round(6371 * 2 * Math.asin(Math.sqrt(a)))
}

/** Ближайшие населённые пункты к координатам (для «определить моё местоположение»). */
export function citiesOf(data: LocationsData | null, region = ''): Settlement[] {
  return settlements(data).filter((s) => s.city && (!region || s.region === region))
}

export function nearestSettlements(data: LocationsData | null, lat: number, lon: number, limit = 8): Settlement[] {
  return settlements(data)
    .map((s) => ({ s, d: distanceKm(lat, lon, s.lat, s.lon) ?? Infinity }))
    .sort((a, b) => a.d - b.d)
    .slice(0, limit)
    .map((x) => x.s)
}

/** Адрес одной строкой: «Вилояти Суғд · Б. Ғафуров · Хистеварз · ул. Ленина, 5». */
export function formatAddress(address: Partial<AddressValue> | null | undefined): string {
  if (!address) return ''
  const parts = [address.region, address.district, address.settlement].map((p) => String(p ?? '').trim()).filter(Boolean)
  const street = String(address.street ?? '').trim()
  if (street) parts.push(street)
  return parts.join(' · ')
}

/** Название города для доставки (по нему считается стоимость доставки). */
export function deliveryCity(address: Partial<AddressValue> | null | undefined, fallback = 'Душанбе'): string {
  const settlement = String(address?.settlement ?? '').trim()
  if (settlement) return settlement
  const region = String(address?.region ?? '').trim()
  return region || fallback
}

/** Сохранение/чтение выбранного адреса покупателя. */
const ADDRESS_KEY = 'bozortj.address'

export function loadSavedAddress(): AddressValue | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(ADDRESS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as AddressValue
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function saveAddress(address: AddressValue | null): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (!address) localStorage.removeItem(ADDRESS_KEY)
    else localStorage.setItem(ADDRESS_KEY, JSON.stringify(address))
  } catch {
    /* приватный режим */
  }
}
