// BozorTJ · филиалы глазами покупателя.
//
// Два блока:
//   BranchesBlock — «📍 Есть в филиалах» в карточке товара: список филиалов
//                   с расстоянием, остатком и кнопкой «Заказать отсюда».
//   BranchSheet   — выбор филиала при оформлении заказа (нижняя шторка),
//                   показывает, где хватает остатка на всю корзину.
import { Icon } from '../icons'
import type { BranchOption } from '../store'

/** 12.4 → «12 км», 0.35 → «350 м», null → «». */
function fmtDistance(km: number | null | undefined): string {
  if (km === null || km === undefined || !Number.isFinite(km)) return ''
  if (km < 1) return `${Math.max(50, Math.round(km * 1000 / 50) * 50)} м`
  if (km < 10) return `${km.toFixed(1).replace('.', ',')} км`
  return `${Math.round(km)} км`
}

interface BlockProps {
  branches: BranchOption[]
  loading: boolean
  /** Адрес покупателя: по нему считаем расстояние. */
  myPlace: string
  hasAddress: boolean
  onOrderHere: (storeId: number) => void
  onOpenStore: (storeId: number) => void
  onAddress: () => void
}

export function BranchesBlock(props: BlockProps) {
  const { branches, loading } = props
  if (loading) {
    return (
      <div className="mini-card store-branch-block">
        <h4><Icon e="📍" /> Есть в филиалах</h4>
        <div className="branch-skel" />
        <div className="branch-skel short" />
      </div>
    )
  }
  if (!branches.length) return null
  return (
    <div className="mini-card store-branch-block">
      <h4><Icon e="📍" /> Есть в филиалах <span className="branch-count-badge">{branches.length}</span></h4>
      {props.hasAddress ? (
        <p className="branch-hint">Ближайшие к адресу: {props.myPlace || 'ваш город'}</p>
      ) : (
        <button className="branch-hint link" onClick={props.onAddress}>
          Укажи свой город — покажем расстояние до филиалов →
        </button>
      )}
      <div className="branch-list">
        {branches.map((b) => {
          const dist = fmtDistance(b.distanceKm)
          return (
            <div className="branch-item" key={b.storeId}>
              <div className="branch-item-main">
                <button className="branch-item-name" onClick={() => props.onOpenStore(b.storeId)}>
                  {b.name}
                </button>
                <div className="branch-item-meta">
                  <span className="branch-item-addr"><Icon e="📍" /> {b.address || 'адрес уточняется'}</span>
                  {dist ? <span className="branch-item-dist">· {dist}</span> : null}
                </div>
                <span className={`branch-item-stock ${b.stock <= 3 ? 'low' : ''}`}>
                  {b.stock > 3 ? `✓ ${b.stock} шт` : `осталось ${b.stock} шт`}
                </span>
              </div>
              <button className="branch-order-btn" onClick={() => props.onOrderHere(b.storeId)}>
                Заказать отсюда
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export interface BranchChoice {
  storeId: number
  name: string
  address: string
  distanceKm: number | null
  /** Сколько позиций корзины есть в этом филиале в нужном количестве. */
  available: number
  /** Сколько позиций корзины всего. */
  total: number
}

interface SheetProps {
  open: boolean
  choices: BranchChoice[]
  chosenId: number | null
  onPick: (storeId: number) => void
  onClose: () => void
}

export function BranchSheet(props: SheetProps) {
  if (!props.open) return null
  return (
    <div className="sheet-bg" onClick={props.onClose}>
      <div className="sheet branch-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grab" />
        <div className="sheet-head">
          <h3><Icon e="🏬" /> Откуда заказать</h3>
          <button className="x-btn" onClick={props.onClose} aria-label="Закрыть"><Icon e="✕" /></button>
        </div>
        <p className="branch-sheet-sub">Заказ придёт в выбранный филиал — он соберёт и передаст курьеру.</p>
        <div className="branch-choices">
          {props.choices.map((c) => {
            const dist = fmtDistance(c.distanceKm)
            const full = c.available >= c.total && c.total > 0
            const none = c.available === 0
            return (
              <button
                key={c.storeId}
                className={`branch-choice ${props.chosenId === c.storeId ? 'on' : ''} ${none ? 'none' : ''}`}
                disabled={none}
                onClick={() => props.onPick(c.storeId)}
              >
                <span className="bc-radio">{props.chosenId === c.storeId ? '●' : '○'}</span>
                <span className="bc-text">
                  <b>{c.name}</b>
                  <small><Icon e="📍" /> {c.address || 'адрес уточняется'}{dist ? ` · ${dist}` : ''}</small>
                  <small className={full ? 'bc-ok' : none ? 'bc-no' : 'bc-part'}>
                    {full
                      ? '✓ есть всё из корзины'
                      : none
                        ? '✗ нет товаров из корзины'
                        : `есть ${c.available} из ${c.total} позиций`}
                  </small>
                </span>
              </button>
            )
          })}
          {props.choices.length === 0 && (
            <div className="branch-empty">У этого магазина нет филиалов — заказ придёт в сам магазин.</div>
          )}
        </div>
        <div style={{ height: 10 }} />
      </div>
    </div>
  )
}
