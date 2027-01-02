// Автоперевод интерфейса на таджикский.
//
// Зачем так: экранов много, и переписывать каждую строку в каждом компоненте —
// долго и опасно (легко сломать программу). Здесь словарь "русская строка → таджикская",
// а сам переводчик проходит по тексту на экране и подменяет только те строки,
// которые есть в словаре. Нет перевода — остаётся русский текст, ничего не ломается.
//
// Работает и для placeholder/title/aria-label, и добирает новые элементы после
// перерисовок (MutationObserver).

import { getLang, subscribeLang } from './i18n'
import { RU_TG } from './tg-dict'

const ATTRS = ['placeholder', 'title', 'aria-label', 'alt']
const norm = (value: string) => value.replace(/\s+/g, ' ').trim()

/** Строки с числами/именами — их нельзя держать в словаре, ловим правилами. */
const PATTERNS: Array<[RegExp, string]> = [
  [/^Заказ № ?(\d+)$/, 'Фармоиши № $1'],
  [/^Заказ № ?(\d+) отменён$/, 'Фармоиши № $1 бекор шуд'],
  [/^Товаров: ?(\d+)$/, 'Молҳо: $1'],
  [/^Итого: ?(.+)$/, 'Ҳамагӣ: $1'],
  [/^Доставка: ?(.+)$/, 'Расонидан: $1'],
  [/^Скидка: ?(.+)$/, 'Тахфиф: $1'],
  [/^К оплате: ?(.+)$/, 'Барои пардохт: $1'],
  [/^Операция № ?(.+)$/, 'Амалиёти № $1'],
  [/^Показать отзывы \((\d+)\)$/, 'Нишон додани шарҳҳо ($1)'],
  [/^(\d+) (отзыв|отзыва|отзывов)$/, '$1 шарҳ'],
  [/^осталось (\d+) шт$/, '$1 дона мондааст'],
  [/^Осталось (\d+) шт — успей купить$/, '$1 дона мондааст — зуд бошед'],
  [/^Прибудет примерно через (\d+) мин$/, 'Тақрибан баъди $1 дақиқа ме расад'],
  [/^заканчиваются: (\d+) шт$/, 'тамом мешавад: $1 дона'],
  [/^· осталось (\d+) дн\.$/, '· $1 рӯз монд'],
  [/^стало (\d+) шт$/, '$1 дона шуд'],
  [/^За последние (\d+) дней$/, 'Дар охирин $1 рӯз'],
  [/^(\d+) зак\.$/, '$1 фармоиш'],
  [/^Сегодня, (\d{1,2}:\d{2})$/, 'Имрӯз, $1'],
  [/^Вчера, (\d{1,2}:\d{2})$/, 'Дирӯз, $1'],
  [/^Позавчера, (\d{1,2}:\d{2})$/, '2 рӯз пеш, $1'],
  [/^Этот чек уже использован для оплаты заказа № ?(\d+) от ([\d.]+) — не принимайте$/, 'Ин чек аллакай барои пардохти фармоиши № $1 аз $2 истифода шудааст — қабул накунед'],
  [/^Этот чек уже использован для оплаты заказа № ?(\d+) — не принимайте$/, 'Ин чек аллакай барои пардохти фармоиши № $1 истифода шудааст — қабул накунед'],
  [/^№ операции (.+), сумма (.+) с\. — можно принимать$/, '№ амалиёт $1, маблағ $2 с. — қабул кардан мумкин'],
  [/^№ операции (.+), сумма (.+) с\. — в чеке нет подтверждения «успешный», проверьте вручную$/, '№ амалиёт $1, маблағ $2 с. — дар чек тасдиқи «муваффақ» нест, дастӣ санҷед'],
]

export function translateLine(input: string): string | null {
  const key = norm(input)
  if (!key) return null
  const direct = RU_TG[key]
  if (direct) return direct
  for (const [re, repl] of PATTERNS) {
    if (re.test(key)) return key.replace(re, repl)
  }
  // Смешанные строки («Гум · стало 13 шт · Заказ №1001») — целиком в словаре
  // их нет, пробуем по сегментам между «·». Меняем только то, что смогли.
  if (key.includes('·')) {
    const parts = key.split('·').map((p) => p.trim())
    if (parts.length > 1) {
      let changed = false
      const joined = parts
        .map((part) => {
          const seg = RU_TG[part]
          if (seg) {
            changed = true
            return seg
          }
          for (const [re, repl] of PATTERNS) {
            if (re.test(part)) {
              changed = true
              return part.replace(re, repl)
            }
          }
          return part
        })
        .join(' · ')
      if (changed) return joined
    }
  }
  return null
}

const known = new Set<Text>()
const originals = new WeakMap<Text, string>()
const attrKnown = new Set<Element>()
const attrOriginals = new WeakMap<Element, Record<string, string>>()

function withSameSpacing(original: string, translated: string): string {
  const lead = original.match(/^\s*/)?.[0] ?? ''
  const tail = original.match(/\s*$/)?.[0] ?? ''
  return `${lead}${translated}${tail}`
}

function translateTextNode(node: Text) {
  const current = node.nodeValue ?? ''
  if (!norm(current)) return
  if (!originals.has(node)) originals.set(node, current)
  const source = originals.get(node) as string
  const out = translateLine(source)
  if (out == null) return
  const next = withSameSpacing(source, out)
  if (node.nodeValue !== next) node.nodeValue = next
  known.add(node)
}

function translateAttrs(el: Element) {
  let saved = attrOriginals.get(el)
  if (!saved) {
    saved = {}
    attrOriginals.set(el, saved)
  }
  for (const name of ATTRS) {
    const value = el.getAttribute(name)
    if (!value || !norm(value)) continue
    if (!(name in saved)) saved[name] = value
    const out = translateLine(saved[name])
    if (out != null && value !== out) {
      el.setAttribute(name, out)
      attrKnown.add(el)
    }
  }
}

function walk(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root as Text)
    return
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return
  translateAttrs(root as Element)
  const doc = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let node = doc.nextNode()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) translateTextNode(node as Text)
    else translateAttrs(node as Element)
    node = doc.nextNode()
  }
}

function restore() {
  for (const node of known) {
    const original = originals.get(node)
    if (original != null) node.nodeValue = original
  }
  known.clear()
  for (const el of attrKnown) {
    const saved = attrOriginals.get(el)
    if (!saved) continue
    for (const [name, value] of Object.entries(saved)) el.setAttribute(name, value)
  }
  attrKnown.clear()
}

let started = false
let scheduled = false

export function startTranslator() {
  if (started || typeof document === 'undefined') return
  started = true

  const run = () => {
    if (getLang() === 'tg') walk(document.body)
    else restore()
  }

  const schedule = () => {
    if (scheduled) return
    scheduled = true
    const act = () => {
      scheduled = false
      run()
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(act)
    else setTimeout(act, 30)
  }

  const observer = new MutationObserver(schedule)
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  })

  subscribeLang(schedule)
  run()
}
