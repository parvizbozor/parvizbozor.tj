// Коллекция готовых фото товаров: настоящие фотографии, скачанные из открытых
// источников (Pexels — свободная лицензия, можно использовать в магазине без
// указания автора), уменьшенные до ~900 px и пережатые в webp.
//
// Файлы лежат в public/catalog/<категория>/*.webp — по папкам, как в архиве:
//   elektronika · odezhda · dom · krasota · produkty · deti · sport · knigi · cveti
// Вся коллекция весит около 1 МБ, поэтому работает и офлайн в приложении Windows/Android.

export interface LibraryPhoto {
  id: string
  /** Название для карточки в галерее. */
  title: string
  /** Файл внутри public/catalog (с папкой категории). */
  file: string
  /** Слова для поиска: русские, таджикские и английские. */
  tags: string[]
  /** Категория каталога платформы. */
  category: string
}

export const PHOTO_CATEGORIES: { slug: string; title: string; icon: string }[] = [
  { slug: 'all', title: 'Все фото', icon: '🖼️' },
  { slug: 'elektronika', title: 'Техника', icon: '📱' },
  { slug: 'odezhda', title: 'Одежда и обувь', icon: '👕' },
  { slug: 'dom', title: 'Дом и уют', icon: '🏠' },
  { slug: 'krasota', title: 'Красота', icon: '💄' },
  { slug: 'produkty', title: 'Продукты', icon: '🧺' },
  { slug: 'deti', title: 'Детям', icon: '🧸' },
  { slug: 'sport', title: 'Спорт', icon: '🏋️' },
  { slug: 'knigi', title: 'Книги', icon: '📚' },
  { slug: 'cveti', title: 'Цветы', icon: '💐' },
]

export const PHOTO_LIBRARY: LibraryPhoto[] = [
  // ---------- Техника ----------
  { id: 'phone', title: 'Смартфон', file: 'elektronika/phone.webp', category: 'elektronika',
    tags: ['телефон', 'смартфон', 'мобильник', 'мобильный', 'андроид', 'айфон', 'phone', 'smartphone', 'android', 'iphone', 'телефони'] },
  { id: 'phone-2', title: 'Смартфон (светлый)', file: 'elektronika/phone-2.webp', category: 'elektronika',
    tags: ['телефон', 'смартфон', 'белый', 'phone', 'smartphone', 'white', 'телефони'] },
  { id: 'phone-3', title: 'Смартфон (вид сверху)', file: 'elektronika/phone-3.webp', category: 'elektronika',
    tags: ['телефон', 'смартфон', 'экран', 'phone', 'smartphone', 'screen', 'телефони'] },
  { id: 'laptop', title: 'Ноутбук', file: 'elektronika/laptop.webp', category: 'elektronika',
    tags: ['ноутбук', 'компьютер', 'лэптоп', 'laptop', 'notebook', 'computer', 'компютер'] },
  { id: 'laptop-2', title: 'Ноутбук (серый)', file: 'elektronika/laptop-2.webp', category: 'elektronika',
    tags: ['ноутбук', 'компьютер', 'рабочий', 'laptop', 'computer', 'office', 'компютер'] },
  { id: 'headphones', title: 'Наушники', file: 'elektronika/headphones.webp', category: 'elektronika',
    tags: ['наушники', 'гарнитура', 'headphones', 'headset', 'audio', 'беспроводные'] },
  { id: 'headphones-2', title: 'Беспроводные наушники', file: 'elektronika/headphones-2.webp', category: 'elektronika',
    tags: ['наушники', 'беспроводные', 'bluetooth', 'headphones', 'wireless', 'гарнитура'] },
  { id: 'tv', title: 'Телевизор', file: 'elektronika/tv.webp', category: 'elektronika',
    tags: ['телевизор', 'тв', 'экран', 'tv', 'television', 'smart tv', 'телевизор'] },

  // ---------- Одежда и обувь ----------
  { id: 'sneakers', title: 'Кроссовки', file: 'odezhda/sneakers.webp', category: 'odezhda',
    tags: ['кроссовки', 'обувь', 'ботинки', 'sneakers', 'shoes', 'footwear', 'пойафзол'] },
  { id: 'sneakers-2', title: 'Кроссовки (светлые)', file: 'odezhda/sneakers-2.webp', category: 'odezhda',
    tags: ['кроссовки', 'обувь', 'белые', 'sneakers', 'shoes', 'white', 'пойафзол'] },
  { id: 'sneakers-3', title: 'Кроссовки (спортивные)', file: 'odezhda/sneakers-3.webp', category: 'odezhda',
    tags: ['кроссовки', 'спорт', 'обувь', 'sneakers', 'running', 'sport', 'пойафзол'] },
  { id: 'jacket', title: 'Куртка', file: 'odezhda/jacket.webp', category: 'odezhda',
    tags: ['куртка', 'пуховик', 'одежда', 'jacket', 'coat', 'winter', 'зима', 'курта'] },
  { id: 'jacket-2', title: 'Зимняя куртка', file: 'odezhda/jacket-2.webp', category: 'odezhda',
    tags: ['куртка', 'зимняя', 'теплая', 'jacket', 'winter coat', 'курта', 'зимистон'] },

  // ---------- Дом и уют ----------
  { id: 'sofa', title: 'Диван', file: 'dom/sofa.webp', category: 'dom',
    tags: ['диван', 'мебель', 'sofa', 'couch', 'furniture', 'диван'] },
  { id: 'fridge', title: 'Холодильник', file: 'dom/fridge.webp', category: 'dom',
    tags: ['холодильник', 'техника', 'fridge', 'refrigerator', 'холодильник'] },
  { id: 'fridge-2', title: 'Холодильник (стальной)', file: 'dom/fridge-2.webp', category: 'dom',
    tags: ['холодильник', 'кухня', 'fridge', 'refrigerator', 'steel', 'холодильник'] },
  { id: 'kitchen', title: 'Кухня с техникой', file: 'dom/kitchen.webp', category: 'dom',
    tags: ['кухня', 'техника', 'kitchen', 'appliances', 'ошхона'] },
  { id: 'washer', title: 'Стиральная машина', file: 'dom/washer.webp', category: 'dom',
    tags: ['стиральная', 'машинка', 'стиралка', 'washer', 'washing machine', 'техника', 'дом'] },
  { id: 'washer-2', title: 'Стиральная машина (белая)', file: 'dom/washer-2.webp', category: 'dom',
    tags: ['стиральная', 'машинка', 'washer', 'washing machine', 'white', 'дом'] },
  { id: 'kettle', title: 'Чайник', file: 'dom/kettle.webp', category: 'dom',
    tags: ['чайник', 'посуда', 'kettle', 'tea', 'кухня', 'чойник'] },

  // ---------- Красота ----------
  { id: 'perfume', title: 'Духи', file: 'krasota/perfume.webp', category: 'krasota',
    tags: ['духи', 'парфюм', 'аромат', 'perfume', 'fragrance', 'атир'] },
  { id: 'perfume-2', title: 'Парфюм (светлый)', file: 'krasota/perfume-2.webp', category: 'krasota',
    tags: ['духи', 'парфюм', 'подарок', 'perfume', 'gift', 'атир'] },
  { id: 'perfume-3', title: 'Парфюм (минимализм)', file: 'krasota/perfume-3.webp', category: 'krasota',
    tags: ['духи', 'парфюм', 'косметика', 'perfume', 'cosmetics', 'атир'] },

  // ---------- Продукты ----------
  { id: 'fruits', title: 'Фрукты', file: 'produkty/fruits.webp', category: 'produkty',
    tags: ['фрукты', 'еда', 'продукты', 'fruit', 'food', 'мева'] },
  { id: 'vegetables', title: 'Овощи', file: 'produkty/vegetables.webp', category: 'produkty',
    tags: ['овощи', 'еда', 'продукты', 'vegetables', 'food', 'сабзавот'] },
  { id: 'market', title: 'Продуктовый прилавок', file: 'produkty/market.webp', category: 'produkty',
    tags: ['рынок', 'прилавок', 'продукты', 'market', 'grocery', 'бозор'] },

  // ---------- Детям ----------
  { id: 'toys', title: 'Детские игрушки', file: 'deti/toys.webp', category: 'deti',
    tags: ['игрушки', 'дети', 'конструктор', 'toys', 'kids', 'children', 'бозича'] },
  { id: 'toys-2', title: 'Кубики', file: 'deti/toys-2.webp', category: 'deti',
    tags: ['кубики', 'игрушки', 'дети', 'blocks', 'toys', 'kids', 'бозича'] },
  { id: 'toys-3', title: 'Игры для детей', file: 'deti/toys-3.webp', category: 'deti',
    tags: ['игры', 'игрушки', 'дети', 'games', 'toys', 'kids', 'бозича'] },

  // ---------- Спорт ----------
  { id: 'dumbbells', title: 'Гантели', file: 'sport/dumbbells.webp', category: 'sport',
    tags: ['гантели', 'спорт', 'фитнес', 'dumbbells', 'fitness', 'gym', 'варзиш'] },
  { id: 'dumbbells-2', title: 'Гантели (10 кг)', file: 'sport/dumbbells-2.webp', category: 'sport',
    tags: ['гантели', 'спорт', 'тренажёр', 'dumbbells', 'weights', 'gym', 'варзиш'] },
  { id: 'dumbbells-3', title: 'Спортивный зал', file: 'sport/dumbbells-3.webp', category: 'sport',
    tags: ['зал', 'спорт', 'тренажёры', 'gym', 'fitness', 'sport', 'варзиш'] },

  // ---------- Книги ----------
  { id: 'books', title: 'Книги', file: 'knigi/books.webp', category: 'knigi',
    tags: ['книги', 'чтение', 'books', 'book', 'китоб'] },
  { id: 'books-2', title: 'Стопка книг', file: 'knigi/books-2.webp', category: 'knigi',
    tags: ['книги', 'стопка', 'books', 'stack', 'китоб'] },
  { id: 'books-3', title: 'Открытая книга', file: 'knigi/books-3.webp', category: 'knigi',
    tags: ['книга', 'чтение', 'book', 'open book', 'китоб'] },

  // ---------- Цветы ----------
  { id: 'roses', title: 'Розы', file: 'cveti/roses.webp', category: 'cveti',
    tags: ['розы', 'цветы', 'букет', 'roses', 'flowers', 'bouquet', 'гул'] },
  { id: 'roses-2', title: 'Букет роз', file: 'cveti/roses-2.webp', category: 'cveti',
    tags: ['розы', 'букет', 'подарок', 'roses', 'bouquet', 'гул'] },
  { id: 'roses-3', title: 'Красные розы', file: 'cveti/roses-3.webp', category: 'cveti',
    tags: ['розы', 'красные', 'цветы', 'roses', 'red', 'flowers', 'гул'] },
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
  return /\/catalog\/(?:[a-z-]+\/)?[a-z0-9-]+\.webp(\?|$)/i.test(String(url || ''))
}
