// Готовая библиотека фото товаров (как обложки книг в kitobkhona):
// сами картинки лежат в public/catalog/*.webp и весят ~100 КБ на всю коллекцию,
// поэтому продавец может выбрать фото в один клик, ничего не загружая.
// Список встроен в код — работает и офлайн в приложении Windows/Android.

export interface LibraryPhoto {
  id: string
  /** Название для карточки в галерее. */
  title: string
  /** Файл в public/catalog. */
  file: string
  /** Слова для поиска: русские, таджикские и английские. */
  tags: string[]
  /** Категория каталога платформы. */
  category: string
}

export const PHOTO_CATEGORIES: { slug: string; title: string; icon: string }[] = [
  { slug: 'all', title: 'Все фото', icon: '🖼️' },
  { slug: 'elektronika', title: 'Техника', icon: '📱' },
  { slug: 'dom', title: 'Дом и уют', icon: '🏠' },
  { slug: 'odezhda', title: 'Одежда и обувь', icon: '👕' },
]

export const PHOTO_LIBRARY: LibraryPhoto[] = [
  {
    id: 'phone',
    title: 'Смартфон',
    file: 'phone.webp',
    tags: ['телефон', 'смартфон', 'мобильник', 'мобильный', 'андроид', 'айфон', 'phone', 'smartphone', 'android', 'iphone', 'телефони'],
    category: 'elektronika',
  },
  {
    id: 'tv',
    title: 'Телевизор',
    file: 'tv.webp',
    tags: ['телевизор', 'тв', 'экран', 'tv', 'television', 'smart tv', 'телевизор'],
    category: 'elektronika',
  },
  {
    id: 'laptop',
    title: 'Ноутбук',
    file: 'laptop.webp',
    tags: ['ноутбук', 'компьютер', 'лэптоп', 'laptop', 'notebook', 'computer', 'компютер'],
    category: 'elektronika',
  },
  {
    id: 'headphones',
    title: 'Наушники',
    file: 'headphones.webp',
    tags: ['наушники', 'гарнитура', 'headphones', 'headset', 'audio', 'беспроводные'],
    category: 'elektronika',
  },
  {
    id: 'washer',
    title: 'Стиральная машина',
    file: 'washer.webp',
    tags: ['стиральная', 'машинка', 'стиралка', 'washer', 'washing machine', 'техника', 'дом'],
    category: 'dom',
  },
  {
    id: 'fridge',
    title: 'Холодильник',
    file: 'fridge.webp',
    tags: ['холодильник', 'морозильник', 'fridge', 'refrigerator', 'садг', 'дом'],
    category: 'dom',
  },
  {
    id: 'kettle',
    title: 'Чайник',
    file: 'kettle.webp',
    tags: ['чайник', 'электрочайник', 'kettle', 'посуда', 'кухня', 'дом'],
    category: 'dom',
  },
  {
    id: 'sofa',
    title: 'Диван',
    file: 'sofa.webp',
    tags: ['диван', 'мебель', 'sofa', 'couch', 'кресло', 'дом'],
    category: 'dom',
  },
  {
    id: 'sneakers',
    title: 'Кроссовки',
    file: 'sneakers.webp',
    tags: ['кроссовки', 'обувь', 'кеды', 'sneakers', 'shoes', 'спорт', 'footwear'],
    category: 'odezhda',
  },
  {
    id: 'jacket',
    title: 'Куртка',
    file: 'jacket.webp',
    tags: ['куртка', 'пуховик', 'одежда', 'jacket', 'coat', 'winter', 'зима'],
    category: 'odezhda',
  },
]

/** Поиск по названию и словам: «телеф» найдёт смартфон. */
export function searchLibraryPhotos(query: string, category = 'all'): LibraryPhoto[] {
  const q = String(query || '').trim().toLowerCase()
  return PHOTO_LIBRARY.filter((photo) => {
    if (category !== 'all' && photo.category !== category) return false
    if (!q) return true
    if (photo.title.toLowerCase().includes(q)) return true
    return photo.tags.some((tag) => tag.includes(q))
  })
}

/**
 * Абсолютная ссылка на фото коллекции: сохраняем её в товар,
 * чтобы картинка открывалась и на сайте, и в приложении.
 */
export function libraryPhotoUrl(file: string): string {
  const path = `./catalog/${file}`
  try {
    if (typeof window !== 'undefined' && window.location?.href) {
      return new URL(path, window.location.href).href
    }
  } catch {
    /* ниже вернём относительную */
  }
  return path
}

/** Это фото из коллекции (а не загруженное продавцом)? */
export function isLibraryPhoto(url: string): boolean {
  return /\/catalog\/[a-z0-9-]+\.webp(\?|$)/i.test(String(url || ''))
}
