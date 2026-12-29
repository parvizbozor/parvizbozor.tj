// BozorTJ · выбор адреса доставки (шторка снизу).
//
// Адрес собирается из справочника Таджикистана (public/locations.json):
//   регион → район → населённый пункт → улица/дом.
// Плюс кнопка «рядом со мной»: берём координаты телефона и показываем
// ближайшие населённые пункты (та же формула, что в SQL distance_km).
import { useEffect, useMemo, useState } from 'react'
import {
  formatAddress,
  districtsOf,
  inRegion,
  loadLocations,
  nearestSettlements,
  regionNames,
  searchSettlements,
  type AddressValue,
  type LocationsData,
  type Settlement,
} from '../lib/locations'

interface Props {
  value: AddressValue | null
  title?: string
  onSave: (address: AddressValue) => void
  onClose: () => void
  notify?: (msg: string) => void
}

export default function LocationSheet({ value, title = 'Куда доставлять?', onSave, onClose, notify }: Props) {
  const [data, setData] = useState<LocationsData | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [region, setRegion] = useState(value?.region || '')
  const [picked, setPicked] = useState<Settlement | null>(
    value?.settlement
      ? { name: value.settlement, region: value.region, lat: value.lat ?? 0, lon: value.lon ?? 0, city: false }
      : null,
  )
  const [district, setDistrict] = useState(value?.district || '')
  const [street, setStreet] = useState(value?.street || '')
  const [geoBusy, setGeoBusy] = useState(false)

  useEffect(() => {
    let alive = true
    loadLocations().then((d) => {
      if (!alive) return
      setData(d)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [])

  const regions = useMemo(() => (data ? regionNames(data) : []), [data])
  const list = useMemo(() => {
    if (!data) return []
    if (query.trim()) return searchSettlements(data, query, 80)
    if (region) return inRegion(data, region, 80)
    return searchSettlements(data, '', 40)
  }, [data, query, region])
  const districts = useMemo(() => (data && region ? districtsOf(data, region) : []), [data, region])

  function pickGeo() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      notify?.('Телефон не даёт координаты — выбери город в списке')
      return
    }
    setGeoBusy(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const near = nearestSettlements(data, pos.coords.latitude, pos.coords.longitude, 12)
        setGeoBusy(false)
        if (!near.length) {
          notify?.('Не получилось определить город — выбери вручную')
          return
        }
        setRegion(near[0].region)
        setQuery('')
        setPicked(near[0])
        notify?.(`📍 Ближайший населённый пункт: ${near[0].name}`)
      },
      () => {
        setGeoBusy(false)
        notify?.('Доступ к геолокации закрыт — выбери город вручную')
      },
      { timeout: 8000, maximumAge: 60000 },
    )
  }

  function choose(s: Settlement) {
    setPicked(s)
    setRegion(s.region)
    setDistrict('')
  }

  function save() {
    if (!picked) return
    onSave({
      region: picked.region,
      district,
      settlement: picked.name,
      lat: picked.lat,
      lon: picked.lon,
      street: street.trim(),
    })
  }

  return (
    <div className="sheet-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-label={title}>
        <div className="sheet-grab" />
        <div className="sheet-head">
          <h3>{picked ? 'Адрес доставки' : title}</h3>
          <button className="x-btn" onClick={onClose} aria-label="Закрыть">✕</button>
        </div>

        {!picked ? (
          <>
            <div className="loc-search">
              <span>🔍</span>
              <input
                autoFocus
                placeholder="Город, район или нас. пункт…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  if (e.target.value) setRegion('')
                }}
              />
              {query && <button onClick={() => setQuery('')}>✕</button>}
            </div>

            <button className="loc-geo" disabled={geoBusy} onClick={pickGeo}>
              {geoBusy ? '⏳ Определяем…' : '📍 Рядом со мной'}
            </button>

            {!query && regions.length > 0 && (
              <div className="loc-regions">
                {regions.map((r) => (
                  <button key={r} className={`loc-region ${region === r ? 'on' : ''}`} onClick={() => setRegion(region === r ? '' : r)}>
                    {r}
                  </button>
                ))}
              </div>
            )}

            <div className="loc-list">
              {loading && <div className="loc-empty">Загружаем адреса Таджикистана…</div>}
              {!loading && list.length === 0 && <div className="loc-empty">Ничего не нашлось. Попробуй другое название.</div>}
              {list.map((s) => (
                <button key={`${s.region}-${s.name}-${s.lat}`} className={`loc-row ${s.city ? 'city' : ''}`} onClick={() => choose(s)}>
                  <span className="loc-pin">{s.city ? '🏙️' : '📍'}</span>
                  <span className="loc-name">{s.name}</span>
                  <span className="loc-region-tag">{s.region}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="loc-picked">
              <div className="loc-picked-main">
                <b>{picked.name}</b>
                <span>{picked.region}</span>
              </div>
              <button className="loc-change" onClick={() => setPicked(null)}>Изменить</button>
            </div>

            {districts.length > 0 && (
              <>
                <div className="sheet-label">Район (необязательно)</div>
                <div className="loc-regions">
                  {districts.slice(0, 14).map((d) => (
                    <button key={d.name} className={`loc-region ${district === d.name ? 'on' : ''}`} onClick={() => setDistrict(district === d.name ? '' : d.name)}>
                      {d.name}
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="sheet-label">Улица, дом, квартира</div>
            <div className="loc-search">
              <span>🏠</span>
              <input placeholder="Например: ул. Рудаки, 56, кв. 12" value={street} onChange={(e) => setStreet(e.target.value)} />
            </div>

            <button className="btn-primary sheet-save" onClick={save}>Готово · {formatAddress({ ...picked, district, street }) || picked.name}</button>
          </>
        )}
      </div>
    </div>
  )
}
