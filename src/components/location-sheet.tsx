// BozorTJ · выбор адреса доставки (шторка снизу).
//
// Адрес собирается из справочника Таджикистана (public/locations.json):
//   регион → район → населённый пункт → улица/дом.
// Плюс кнопка «рядом со мной»: берём координаты телефона и показываем
// ближайшие населённые пункты (та же формула, что в SQL distance_km).
//
// Важно: город/село берём ТОЛЬКО из справочника — как только в поиске есть
// совпадения, сверху сразу появляется подсказка «похоже, это он» с кнопкой.
// Так адреса не смешиваются: улица пишется отдельно, а населённый пункт
// всегда имеет точные координаты и правильный регион.
import { useEffect, useMemo, useState } from 'react'
import { Icon } from '../icons'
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

  // «Похоже, это он»: самое точное совпадение сразу на виду, чтобы адрес
  // выбирали из справочника, а не набирали руками.
  const typed = query.trim().length >= 2
  const best = typed && list.length > 0 ? list[0] : null
  const rest = best ? list.slice(1) : list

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
        notify?.(`Ближайший населённый пункт: ${near[0].name}`)
      },
      () => {
        setGeoBusy(false)
        // В приложении Android разрешение спрашивается в этот момент: если
        // человек только что его выдал — оболочка сама повторит запрос.
        ;(window as unknown as { __geoRetry?: () => void }).__geoRetry = pickGeo
        notify?.('Доступ к геолокации закрыт — разрешите его или выбери город вручную')
      },
      { timeout: 8000, maximumAge: 60000 },
    )
  }

  function choose(s: Settlement) {
    setPicked(s)
    setRegion(s.region)
    setDistrict('')
    setQuery('')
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
          <button className="x-btn" onClick={onClose} aria-label="Закрыть"><Icon e="✕" /></button>
        </div>

        {!picked ? (
          <>
            <div className="loc-search">
              <Icon e="🔍" />
              <input
                autoFocus
                placeholder="Город, район или нас. пункт…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  if (e.target.value) setRegion('')
                }}
              />
              {query && <button onClick={() => setQuery('')} aria-label="Очистить"><Icon e="✕" /></button>}
            </div>

            <button className="loc-geo" disabled={geoBusy} onClick={pickGeo}>
              {geoBusy ? <><Icon e="⏳" /> Определяем…</> : <><Icon e="📍" /> Рядом со мной</>}
            </button>

            {!typed && regions.length > 0 && (
              <div className="loc-regions">
                {regions.map((r) => (
                  <button key={r} className={`loc-region ${region === r ? 'on' : ''}`} onClick={() => setRegion(region === r ? '' : r)}>
                    {r}
                  </button>
                ))}
              </div>
            )}

            {typed && best && (
              <button className="loc-best" onClick={() => choose(best)}>
                <span className="loc-best-tag">Похоже, это он</span>
                <span className="loc-best-main">
                  <Icon e={best.city ? '🏙️' : '📍'} />
                  <b>{best.name}</b>
                  <small>{best.region}</small>
                </span>
                <span className="loc-best-go">Выбрать</span>
              </button>
            )}

            {typed && !loading && (
              <div className="loc-hint">
                {list.length > 0
                  ? `${list.length} совпадений в справочнике — нажми на нужный, чтобы не ошибиться с городом. Улицу впишешь на следующем шаге.`
                  : 'Такого населённого пункта нет в справочнике. Выбери ближайший город из списка — улицу и дом впишешь дальше.'}
              </div>
            )}

            {!typed && (
              <div className="loc-hint">Город, район или село — из справочника Таджикистана. Улицу впишешь на следующем шаге.</div>
            )}

            <div className="loc-list">
              {loading && <div className="loc-empty">Загружаем адреса Таджикистана…</div>}
              {!loading && list.length === 0 && <div className="loc-empty">Ничего не нашлось. Попробуй другое название.</div>}
              {rest.map((s) => (
                <button key={`${s.region}-${s.name}-${s.lat}`} className={`loc-row ${s.city ? 'city' : ''}`} onClick={() => choose(s)}>
                  <span className="loc-pin"><Icon e={s.city ? '🏙️' : '📍'} /></span>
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
              <Icon e="🏠" />
              <input placeholder="Например: ул. Рудаки, 56, кв. 12" value={street} onChange={(e) => setStreet(e.target.value)} />
            </div>

            <button className="btn-primary sheet-save" onClick={save}>Готово · {formatAddress({ ...picked, district, street }) || picked.name}</button>
          </>
        )}
      </div>
    </div>
  )
}
