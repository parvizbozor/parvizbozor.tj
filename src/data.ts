// Дизайн-прототип v2: УНИВЕРСАЛЬНЫЙ маркетплейс. Данные демонстрационные, без сервера.
export type StatusKey = 'new' | 'accepted' | 'assembling' | 'delivering' | 'delivered' | 'cancelled'

export interface Product {
  id: number
  name: string
  brand: string
  sku: string
  category: string // slug категории
  storeId: number // магазин/услуга, который продаёт товар
  price: number
  /** Себестоимость (за сколько купили оптом), сомони. Для чистого прибыля в аналитике. */
  costPrice?: number
  /** Своя стоимость доставки, сомони. 0 = по городу / по умолчанию магазина. */
  deliveryPrice?: number
  discount: number // процент скидки, 0 = нет скидки
  discountEnd?: string
  stock: number
  image: string
  images: string[]
  rating: number
  reviews: number
  sales: number
  description: string
  specs: Record<string, string>
  active: boolean
  is_new?: boolean
}

export interface Category {
  slug: string
  name: string
  icon: string
  active?: boolean // false = Парвиз скрыл категорию из каталога
  /** Подкатегория: slug родителя (этап 5 — дерево каталога). */
  parentSlug?: string
  sort?: number
}

export interface DemoOrder {
  id: number
  number: number
  store_id: number // магазин, которому принадлежит заказ
  customer: string
  phone: string
  city: string
  address: string
  items: { productId: number; name: string; qty: number; price: number }[]
  subtotal: number
  delivery: number
  discount: number
  promo?: string
  total: number
  paymentMethod: 'cash' | 'online_pending'
  paymentStatus: 'unpaid' | 'pending' | 'paid' | 'underpaid' | 'refunded'
  paymentCode?: string
  status: StatusKey
  date: string
  /** Когда продавец принял заказ. */
  acceptedAt?: string
  /** Когда покупатель подтвердил получение. */
  deliveredAt?: string
  /** Когда заказ прибудет (после «В доставке»). */
  etaAt?: string
  /** Через сколько минут прибудет — то, что указал продавец. */
  etaMinutes?: number
  /** Когда заказ отменён. */
  cancelledAt?: string
  comment?: string
  email?: string
  deliveryInfo?: Record<string, unknown>
}

export interface Promo {
  id: number
  code: string
  percent: number
  description: string
  expires: string
  used: number
  active: boolean
}

export interface Zone {
  id: number
  city: string
  cost: number
  freeFrom: number | null
  days: string
}

export const STATUS_LABELS: Record<StatusKey, string> = {
  new: 'Новый',
  accepted: 'Принят',
  assembling: 'Сборка',
  delivering: 'Доставка',
  delivered: 'Готово',
  cancelled: 'Отменён',
}

export const STATUS_FLOW: StatusKey[] = ['new', 'accepted', 'assembling', 'delivering', 'delivered']

// Эффективная цена с учётом скидки
export function effPrice(p: Product): number {
  if (p.discount > 0) return Math.round(p.price * (1 - p.discount / 100))
  return p.price
}

export function fmt(n: number): string {
  return n.toLocaleString('ru-RU')
}

export const CATEGORIES: Category[] = [
  { slug: 'all', name: 'Все товары', icon: '🛍️' },
  { slug: 'elektronika', name: 'Электроника', icon: '📱' },
  { slug: 'odezhda', name: 'Одежда и обувь', icon: '👕' },
  { slug: 'produkty', name: 'Продукты', icon: '🧺' },
  { slug: 'dom', name: 'Дом и уют', icon: '🏠' },
  { slug: 'krasota', name: 'Красота', icon: '💄' },
  { slug: 'sport', name: 'Спорт и отдых', icon: '🚴' },
  { slug: 'deti', name: 'Детям', icon: '🧸' },
  { slug: 'avto', name: 'Авто и мото', icon: '🚗' },
  { slug: 'zdorovie', name: 'Аптека и здоровье', icon: '💊' },
  { slug: 'eda', name: 'Еда с доставкой', icon: '🍔' },
  { slug: 'uslugi', name: 'Услуги', icon: '🔧' },
  { slug: 'knigi', name: 'Книги', icon: '📚' },
  { slug: 'cveti', name: 'Цветы и подарки', icon: '💐' },
]

const img = (id: string) => `https://images.unsplash.com/${id}?q=80&w=900&auto=format&fit=crop`

export const SEED_PRODUCTS: Product[] = [
  // ---------- Электроника ----------
  {
    id: 1, name: 'Смартфон Samsung Galaxy S24 128 ГБ', brand: 'Samsung', sku: 'SAM-S24-128', category: 'elektronika', storeId: 1,
    price: 4200, discount: 15, discountEnd: '31.12.2026', stock: 12,
    image: img('photo-1511707171634-5f897ff02aa9'),
    images: [img('photo-1511707171634-5f897ff02aa9'), img('photo-1565849904461-04a58ad377e0')],
    rating: 4.8, reviews: 124, sales: 342,
    description: 'Флагманский смартфон: яркий AMOLED-экран 120 Гц, мощная камера и аккумулятор на весь день.',
    specs: { 'Память': '128 ГБ', 'Экран': '6.2″ AMOLED 120 Гц', 'Камера': '50 Мп', 'SIM': 'Dual SIM / eSIM' },
    active: true,
  },
  {
    id: 2, name: 'Смартфон Apple iPhone 15 128 ГБ', brand: 'Apple', sku: 'APL-IP15-128', category: 'elektronika', storeId: 1,
    price: 5200, discount: 10, stock: 8,
    image: img('photo-1695048133142-1a20484d2569'),
    images: [img('photo-1695048133142-1a20484d2569')],
    rating: 4.9, reviews: 210, sales: 518,
    description: 'iPhone 15 с Dynamic Island, камерой 48 Мп и портом USB-C.',
    specs: { 'Память': '128 ГБ', 'Экран': '6.1″ Super Retina', 'Камера': '48 Мп', 'Разъём': 'USB-C' },
    active: true,
  },
  {
    id: 3, name: 'Смартфон Xiaomi Redmi Note 13 256 ГБ', brand: 'Xiaomi', sku: 'XIA-RN13', category: 'elektronika', storeId: 1,
    price: 1650, discount: 20, discountEnd: '20.01.2027', stock: 25,
    image: img('photo-1598327105666-5b89351aff97'),
    images: [img('photo-1598327105666-5b89351aff97')],
    rating: 4.6, reviews: 320, sales: 904,
    description: 'Популярный смартфон с AMOLED-экраном, камерой 108 Мп и быстрой зарядкой 33 Вт.',
    specs: { 'Память': '256 ГБ', 'Экран': '6.67″ AMOLED', 'Камера': '108 Мп', 'Зарядка': '33 Вт' },
    active: true,
  },
  {
    id: 4, name: 'Беспроводные наушники Sony WH-1000XM5', brand: 'Sony', sku: 'SON-XM5', category: 'elektronika', storeId: 1,
    price: 1450, discount: 18, discountEnd: '15.01.2027', stock: 15,
    image: img('photo-1505740420928-5e560c06d30e'),
    images: [img('photo-1505740420928-5e560c06d30e'), img('photo-1583394838336-acd977736f90')],
    rating: 4.9, reviews: 187, sales: 433,
    description: 'Флагманские наушники с лучшим шумоподавлением и работой до 30 часов.',
    specs: { 'Тип': 'Беспроводные', 'Шумоподавление': 'Есть', 'Работа': 'до 30 часов', 'Bluetooth': '5.2' },
    active: true,
  },
  {
    id: 5, name: 'Телевизор Samsung 55″ Crystal UHD 4K', brand: 'Samsung', sku: 'SAM-TV55', category: 'elektronika', storeId: 1,
    price: 3600, discount: 15, stock: 4,
    image: img('photo-1593359677879-a4bb92f829d1'),
    images: [img('photo-1593359677879-a4bb92f829d1')],
    rating: 4.8, reviews: 64, sales: 98,
    description: '55-дюймовый телевизор 4K с Smart TV — для фильмов, спорта и игр.',
    specs: { 'Диагональ': '55″', 'Разрешение': '3840×2160', 'Smart TV': 'Есть', 'Wi-Fi': 'Есть' },
    active: true,
  },
  {
    id: 6, name: 'Игровая приставка PlayStation 5 Slim 1 ТБ', brand: 'Sony', sku: 'SON-PS5', category: 'elektronika', storeId: 1,
    price: 2900, discount: 7, stock: 5,
    image: img('photo-1606813907291-d86efa9b94db'),
    images: [img('photo-1606813907291-d86efa9b94db')],
    rating: 4.9, reviews: 156, sales: 264,
    description: 'PS5 Slim на 1 ТБ для игр нового поколения. В комплекте геймпад DualSense.',
    specs: { 'Память': '1 ТБ', '4K': 'Есть', 'Геймпад': 'DualSense в комплекте' },
    active: true,
  },
  // ---------- Одежда и обувь ----------
  {
    id: 7, name: 'Кроссовки Nike Air Max Pulse, красные', brand: 'Nike', sku: 'NIK-AIR42', category: 'odezhda', storeId: 2,
    price: 650, discount: 20, discountEnd: '31.12.2026', stock: 22,
    image: img('photo-1542291026-7eec264c27ff'),
    images: [img('photo-1542291026-7eec264c27ff'), img('photo-1560343090-f0409e92791a')],
    rating: 4.8, reviews: 268, sales: 731,
    description: 'Лёгкие беговые кроссовки с амортизацией Air. Удобны на каждый день и для спорта.',
    specs: { 'Размер': '41–45', 'Материал': 'Текстиль, подошва Air', 'Цвет': 'Красный', 'Сезон': 'Весна–осень' },
    active: true,
  },
  {
    id: 8, name: 'Зимняя куртка мужская с утеплителем', brand: 'Outdoor TJ', sku: 'KURT-ZIM-L', category: 'odezhda', storeId: 2,
    price: 890, discount: 15, stock: 9,
    image: img('photo-1551028719-00167b16eac5'),
    images: [img('photo-1551028719-00167b16eac5')],
    rating: 4.6, reviews: 93, sales: 214,
    description: 'Тёплая куртка на холодную зиму: плотная ткань, капюшон и удобные карманы.',
    specs: { 'Размер': 'L, XL', 'Утеплитель': 'Синтепон', 'Цвет': 'Коричневый', 'Сезон': 'Зима' },
    active: true,
  },
  {
    id: 9, name: 'Худи женское с капюшоном оверсайз', brand: 'BasicStyle', sku: 'HUD-OVS-M', category: 'odezhda', storeId: 2,
    price: 280, discount: 25, discountEnd: '20.01.2027', stock: 31,
    image: img('photo-1556821840-3a63f95609a2'),
    images: [img('photo-1556821840-3a63f95609a2')],
    rating: 4.7, reviews: 176, sales: 402,
    description: 'Мягкое худи из хлопка с начесом. Свободный крой — можно сочетать с чем угодно.',
    specs: { 'Размер': 'S–XL', 'Материал': 'Хлопок', 'Цвет': 'Бежевый', 'Сезон': 'Весна–осень' },
    active: true,
  },
  {
    id: 10, name: 'Джинсы классические синие', brand: 'DenimCo', sku: 'DZIN-KL32', category: 'odezhda', storeId: 2,
    price: 350, discount: 0, stock: 27,
    image: img('photo-1542272604-787c3835535d'),
    images: [img('photo-1542272604-787c3835535d')],
    rating: 4.5, reviews: 88, sales: 189,
    description: 'Классические джинсы из плотного денима. Хорошо садятся и долго служат.',
    specs: { 'Размер': '30–36', 'Материал': 'Деним', 'Цвет': 'Синий', 'Посадка': 'Классическая' },
    active: true,
  },
  {
    id: 11, name: 'Рюкзак городской водоотталкивающий 20 л', brand: 'CityBag', sku: 'RYUK-GOR20', category: 'odezhda', storeId: 2,
    price: 320, discount: 10, stock: 14,
    image: img('photo-1553062407-98eeb64c6a62'),
    images: [img('photo-1553062407-98eeb64c6a62')],
    rating: 4.7, reviews: 121, sales: 298,
    description: 'Рюкзак для учёбы и работы: отделение под ноутбук 15.6″ и карман от дождя.',
    specs: { 'Объём': '20 л', 'Ноутбук': 'до 15.6″', 'Материал': 'Полиэстер', 'Цвет': 'Коричневый' },
    active: true,
  },
  // ---------- Продукты ----------
  {
    id: 12, name: 'Кофе зерновой арабика 1 кг, свежая обжарка', brand: 'Barista TJ', sku: 'KOFE-ZER1', category: 'produkty', storeId: 3,
    price: 180, discount: 0, stock: 45,
    image: img('photo-1559056199-641a0ac8b55e'),
    images: [img('photo-1559056199-641a0ac8b55e')],
    rating: 4.8, reviews: 204, sales: 612,
    description: 'Арабика 100% средней обжарки. Насыщенный вкус без горечи — для дома и офиса.',
    specs: { 'Вес': '1 кг', 'Тип': 'Зерновой', 'Обжарка': 'Средняя', 'Состав': 'Арабика 100%' },
    active: true,
  },
  {
    id: 13, name: 'Оливковое масло Extra Virgin 500 мл', brand: 'Mediterraneo', sku: 'MASLO-OL500', category: 'produkty', storeId: 3,
    price: 95, discount: 0, stock: 38,
    image: img('photo-1474979266404-7eaacbcd87c4'),
    images: [img('photo-1474979266404-7eaacbcd87c4')],
    rating: 4.6, reviews: 67, sales: 154,
    description: 'Масло первого холодного отжима для салатов и домашних блюд.',
    specs: { 'Объём': '500 мл', 'Тип': 'Extra Virgin', 'Отжим': 'Холодный' },
    active: true,
  },
  {
    id: 14, name: 'Набор шоколада ручной работы 300 г', brand: 'SweetTJ', sku: 'SHOK-NAB300', category: 'produkty', storeId: 3,
    price: 65, discount: 15, stock: 52,
    image: img('photo-1511381939415-e44015466834'),
    images: [img('photo-1511381939415-e44015466834')],
    rating: 4.9, reviews: 143, sales: 388,
    description: 'Набор тёмного и молочного шоколада — красиво упакован, подойдёт в подарок.',
    specs: { 'Вес': '300 г', 'Тип': 'Тёмный и молочный', 'Упаковка': 'Подарочная' },
    active: true,
  },
  // ---------- Дом и уют ----------
  {
    id: 15, name: 'Настольная лампа с тёплым светом', brand: 'HomeLight', sku: 'LAMPA-NT1', category: 'dom', storeId: 4,
    price: 240, discount: 20, discountEnd: '31.12.2026', stock: 17,
    image: img('photo-1507473885765-e6ed057f782c'),
    images: [img('photo-1507473885765-e6ed057f782c')],
    rating: 4.7, reviews: 79, sales: 176,
    description: 'Лампа для рабочего стола и чтения: мягкий тёплый свет, регулируемая ножка.',
    specs: { 'Свет': 'Тёплый 3000K', 'Питание': 'Розетка 220В', 'Материал': 'Металл' },
    active: true,
  },
  {
    id: 16, name: 'Мягкое кресло для гостиной', brand: 'Comfort Home', sku: 'KRES-MYAG', category: 'dom', storeId: 4,
    price: 1250, discount: 12, stock: 3,
    image: img('photo-1592078615290-033ee584e267'),
    images: [img('photo-1592078615290-033ee584e267')],
    rating: 4.8, reviews: 45, sales: 67,
    description: 'Удобное кресло с плотной обивкой — для гостиной, спальни или кабинета.',
    specs: { 'Материал': 'Велюр', 'Каркас': 'Дерево', 'Вес': '18 кг' },
    active: true,
  },
  {
    id: 17, name: 'Комнатное растение Монстера в керамическом горшке', brand: 'GreenHome', sku: 'RAST-MON1', category: 'dom', storeId: 4,
    price: 85, discount: 0, stock: 20,
    image: img('photo-1485955900006-10f4d324d411'),
    images: [img('photo-1485955900006-10f4d324d411')],
    rating: 4.5, reviews: 52, sales: 119,
    description: 'Живое растение в красивом горшке — освежит комнату и рабочий стол.',
    specs: { 'Высота': '30–40 см', 'Горшок': 'Керамика', 'Полив': '1 раз в неделю' },
    active: true,
  },
  // ---------- Красота ----------
  {
    id: 18, name: 'Парфюмерная вода 50 мл, стойкий аромат', brand: 'Essence', sku: 'PARF-50ML', category: 'krasota', storeId: 2,
    price: 450, discount: 18, stock: 13,
    image: img('photo-1541643600914-78b5ba8cba85'),
    images: [img('photo-1541643600914-78b5ba8cba85')],
    rating: 4.8, reviews: 167, sales: 356,
    description: 'Стойкий аромат на весь день: свежие ноты с тёплым шлейфом.',
    specs: { 'Объём': '50 мл', 'Стойкость': 'до 10 часов', 'Тип': 'Унисекс' },
    active: true,
  },
  // ---------- Спорт ----------
  {
    id: 19, name: 'Велосипед городской горный 27.5″', brand: 'Velosport', sku: 'VELO-GOR275', category: 'sport', storeId: 5,
    price: 1850, discount: 10, stock: 6,
    image: img('photo-1485965120184-e220f721d03e'),
    images: [img('photo-1485965120184-e220f721d03e')],
    rating: 4.6, reviews: 58, sales: 84,
    description: 'Городской велосипед для езды по улицам и лёгким маршрутам. 21 скорость.',
    specs: { 'Колёса': '27.5″', 'Скорости': '21', 'Рама': 'Алюминий', 'Тормоза': 'Дисковые' },
    active: true,
  },
  // ---------- Детям ----------
  {
    id: 20, name: 'Детский конструктор 250 деталей', brand: 'KidsPlay', sku: 'KONSTR-250', category: 'deti', storeId: 6,
    price: 340, discount: 15, discountEnd: '15.01.2027', stock: 26,
    image: img('photo-1587654780291-39c9404d746b'),
    images: [img('photo-1587654780291-39c9404d746b')],
    rating: 4.9, reviews: 231, sales: 549,
    description: 'Яркий конструктор развивает фантазию и мелкую моторику. Детали совместимы с популярными брендами.',
    specs: { 'Деталей': '250', 'Возраст': 'от 4 лет', 'Материал': 'Безопасный пластик' },
    active: true,
  },
  {
    id: 21, name: 'Детские кроссовки на липучках', brand: 'KidsStyle', sku: 'KROS-DET28', category: 'deti', storeId: 6,
    price: 220, discount: 10, stock: 19,
    image: img('photo-1560343090-f0409e92791a'),
    images: [img('photo-1560343090-f0409e92791a')],
    rating: 4.7, reviews: 94, sales: 203,
    description: 'Лёгкие кроссовки для детского сада и прогулок. Застёжка-липучка — удобно самому.',
    specs: { 'Размеры': '26–32', 'Застёжка': 'Липучка', 'Материал': 'Текстиль' },
    active: true,
  },
  {
    id: 22, name: 'Автомобильный видеорегистратор Full HD с камерой заднего вида', brand: 'RoadCam', sku: 'VIDEO-REG1', category: 'avto', storeId: 7,
    price: 390, discount: 15, discountEnd: '31.01.2027', stock: 16,
    image: img('photo-1502877338535-766e1452684a'),
    images: [img('photo-1502877338535-766e1452684a')],
    rating: 4.6, reviews: 73, sales: 141,
    description: 'Видеорегистратор с фронтальной и задней камерой, ночной съёмкой и записью по кругу.',
    specs: { 'Разрешение': 'Full HD 1080p', 'Камера заднего вида': 'Есть', 'Экран': '3″', 'Ночной режим': 'Есть' },
    active: true,
  },
  {
    id: 23, name: 'Витаминный комплекс Омега-3, 60 капсул', brand: 'HealthLife', sku: 'VIT-OM3', category: 'zdorovie', storeId: 8,
    price: 120, discount: 0, stock: 44,
    image: img('photo-1584308666744-24d5c474f2ae'),
    images: [img('photo-1584308666744-24d5c474f2ae')],
    rating: 4.7, reviews: 119, sales: 267,
    description: 'Омега-3 для сердца, памяти и хорошего самочувствия. Одна капсула в день.',
    specs: { 'Капсул': '60 шт', 'Приём': '1 капсула в день', 'Курс': '2 месяца' },
    active: true,
  },
  {
    id: 24, name: 'Бургер сет «Домашний» ×2 с картофелем фри', brand: 'Burger House', sku: 'BURG-SET2', category: 'eda', storeId: 9,
    price: 145, discount: 20, stock: 25,
    image: img('photo-1568901346375-23c9450c58cd'),
    images: [img('photo-1568901346375-23c9450c58cd')],
    rating: 4.8, reviews: 342, sales: 1024,
    description: 'Два домашних бургера с говядиной и картофель фри. Привезем горячим за 30–45 минут.',
    specs: { 'Состав': '2 бургера + фри', 'Вес': '≈650 г', 'Доставка': '30–45 минут' },
    active: true,
  },
  {
    id: 25, name: 'Пицца Пепперони 30 см на тонком тесте', brand: 'Burger House', sku: 'PIZZA-PEP30', category: 'eda', storeId: 9,
    price: 110, discount: 0, stock: 20,
    image: img('photo-1513104890138-7c749659a591'),
    images: [img('photo-1513104890138-7c749659a591')],
    rating: 4.7, reviews: 198, sales: 655,
    description: 'Горячая пицца с пепперони и тянущимся сыром — из печи сразу в доставку.',
    specs: { 'Диаметр': '30 см', 'Тесто': 'Тонкое', 'Доставка': '30–45 минут' },
    active: true,
  },
  {
    id: 26, name: 'Ремонт смартфонов: замена экрана с гарантией', brand: 'Usta24', sku: 'USL-REMO1', category: 'uslugi', storeId: 15,
    price: 150, discount: 10, stock: 99,
    image: img('photo-1530124566582-a618bc2615dc'),
    images: [img('photo-1530124566582-a618bc2615dc')],
    rating: 4.9, reviews: 87, sales: 176,
    description: 'Замена разбитого экрана любого смартфона за 1 день. Цена указана за работу, экран оплачивается отдельно после диагностики.',
    specs: { 'Срок': '1 день', 'Гарантия': '30 дней', 'Диагностика': 'Бесплатно' },
    active: true,
  },
  {
    id: 27, name: 'Книга-бестселлер в твёрдом переплёте, 320 страниц', brand: 'KitobShop', sku: 'KNIGA-BEST', category: 'knigi', storeId: 11,
    price: 95, discount: 10, stock: 34,
    image: img('photo-1512820790803-83ca734da794'),
    images: [img('photo-1512820790803-83ca734da794')],
    rating: 4.8, reviews: 66, sales: 159,
    description: 'Популярная художественная книга в твёрдом переплёте — хороший подарок себе и близким.',
    specs: { 'Страниц': '320', 'Переплёт': 'Твёрдый', 'Язык': 'Русский' },
    active: true,
  },
  {
    id: 28, name: 'Букет свежих роз 25 штук с доставкой курьером', brand: 'Florist TJ', sku: 'BUKET-ROZ25', category: 'cveti', storeId: 12,
    price: 320, discount: 15, stock: 12,
    image: img('photo-1490750967868-88aa4486c946'),
    images: [img('photo-1490750967868-88aa4486c946')],
    rating: 4.9, reviews: 112, sales: 231,
    description: 'Свежие розы, собранные сегодня утром. Доставим за 60 минут по городу с открыткой в подарок.',
    specs: { 'Цветов': '25 роз', 'Доставка': '≈60 минут', 'Открытка': 'В подарок' },
    active: true,
  },
  {
    id: 29, name: 'Вызов мастера на дом: сантехник и электрик', brand: 'Usta24', sku: 'USL-MASTER', category: 'uslugi', storeId: 15,
    price: 80, discount: 0, stock: 99,
    image: img('photo-1504148455328-c376907d081c'),
    images: [img('photo-1504148455328-c376907d081c')],
    rating: 4.8, reviews: 143, sales: 312,
    description: 'Мастер приедет сегодня: устранить протечку, заменить розетку или выключатель. Оплата после выполненной работы.',
    specs: { 'Выезд': 'По городу', 'Время': '30–60 минут', 'Оплата': 'После работы' },
    active: true,
  },

]

// Фото товаров: настоящие фотографии из коллекции public/catalog (открытые источники,
// свободная лицензия) — работают и без интернета в приложении Windows/Android.
// Если для товара фото нет, остаётся ссылка на Unsplash.
const SEED_LOCAL_PHOTOS: Record<number, string[]> = {
  1: ['elektronika/phone.webp', 'elektronika/phone-2.webp'],
  2: ['elektronika/phone-2.webp', 'elektronika/phone-3.webp'],
  3: ['elektronika/phone-3.webp', 'elektronika/phone.webp'],
  4: ['elektronika/headphones-2.webp', 'elektronika/headphones.webp'],
  5: ['elektronika/tv.webp'],
  7: ['odezhda/sneakers-3.webp', 'odezhda/sneakers-2.webp'],
  8: ['odezhda/jacket-2.webp', 'odezhda/jacket.webp'],
  9: ['odezhda/jacket.webp'],
  12: ['produkty/market.webp', 'produkty/fruits.webp'],
  14: ['produkty/fruits.webp'],
  16: ['dom/sofa.webp'],
  18: ['krasota/perfume.webp', 'krasota/perfume-2.webp'],
  20: ['deti/toys.webp', 'deti/toys-2.webp'],
  21: ['odezhda/sneakers-2.webp'],
  23: ['produkty/vegetables.webp'],
  27: ['knigi/books.webp', 'knigi/books-2.webp'],
  28: ['cveti/roses.webp', 'cveti/roses-2.webp'],
}

for (const product of SEED_PRODUCTS) {
  const files = SEED_LOCAL_PHOTOS[product.id]
  if (!files || !files.length) continue
  product.image = `./catalog/${files[0]}`
  product.images = files.map((f) => `./catalog/${f}`)
}


export const SEED_ORDERS: DemoOrder[] = [
  {
    id: 101, number: 1042, store_id: 1, customer: 'Акмал Каримов', phone: '+992 90 123 45 67', city: 'Душанбе',
    address: 'ул. Рудаки, д. 12, кв. 5',
    items: [
      { productId: 2, name: 'Смартфон Apple iPhone 15 128 ГБ', qty: 1, price: 4680 },
      { productId: 7, name: 'Кроссовки Nike Air Max Pulse, красные', qty: 1, price: 520 },
    ],
    subtotal: 5200, delivery: 0, discount: 0, total: 5200,
    paymentMethod: 'online_pending', paymentStatus: 'unpaid', status: 'new', date: 'Сегодня, 14:20',
    comment: 'Позвонить перед доставкой',
  },
  {
    id: 102, number: 1041, store_id: 2, customer: 'Мавлуда Саидова', phone: '+992 92 555 01 22', city: 'Худжанд',
    address: 'мкр. 8, дом 3, кв. 18',
    items: [
      { productId: 8, name: 'Зимняя куртка мужская с утеплителем', qty: 1, price: 757 },
      { productId: 9, name: 'Худи женское с капюшоном оверсайз', qty: 1, price: 210 },
    ],
    subtotal: 967, delivery: 25, discount: 0, total: 992,
    paymentMethod: 'cash', paymentStatus: 'unpaid', status: 'accepted', date: 'Сегодня, 11:05',
  },
  {
    id: 103, number: 1040, store_id: 1, customer: 'Далер Рахимов', phone: '+992 93 777 88 99', city: 'Бохтар',
    address: 'ул. Вахдат, д. 7',
    items: [
      { productId: 5, name: 'Телевизор Samsung 55″ Crystal UHD 4K', qty: 1, price: 3060 },
      { productId: 15, name: 'Настольная лампа с тёплым светом', qty: 1, price: 192 },
    ],
    subtotal: 3252, delivery: 0, discount: 0, total: 3252,
    paymentMethod: 'cash', paymentStatus: 'paid', status: 'delivering', date: 'Вчера, 17:40',
  },
  {
    id: 104, number: 1039, store_id: 3, customer: 'Зарина Усманова', phone: '+992 90 444 33 22', city: 'Душанбе',
    address: 'пр. Дружбы народов, 45',
    items: [
      { productId: 12, name: 'Кофе зерновой арабика 1 кг, свежая обжарка', qty: 2, price: 180 },
      { productId: 13, name: 'Оливковое масло Extra Virgin 500 мл', qty: 1, price: 95 },
      { productId: 14, name: 'Набор шоколада ручной работы 300 г', qty: 2, price: 55 },
    ],
    subtotal: 565, delivery: 15, discount: 57, promo: 'SALE10', total: 523,
    paymentMethod: 'cash', paymentStatus: 'paid', status: 'delivered', date: 'Вчера, 10:15',
  },
  {
    id: 105, number: 1038, store_id: 1, customer: 'Шерзод Алиев', phone: '+992 98 222 11 00', city: 'Куляб',
    address: 'ул. Сомони, д. 21',
    items: [
      { productId: 6, name: 'Игровая приставка PlayStation 5 Slim 1 ТБ', qty: 1, price: 2697 },
      { productId: 20, name: 'Детский конструктор 250 деталей', qty: 1, price: 289 },
    ],
    subtotal: 2986, delivery: 0, discount: 0, total: 2986,
    paymentMethod: 'online_pending', paymentStatus: 'paid', status: 'assembling', date: 'Позавчера, 19:02',
  },
]

export const SEED_PROMOS: Promo[] = [
  { id: 1, code: 'SALE10', percent: 10, description: 'Скидка 10% на первый заказ', expires: '31.12.2026', used: 37, active: true },
  { id: 2, code: 'TECH5', percent: 5, description: 'Постоянная скидка 5%', expires: '31.12.2026', used: 12, active: true },
  { id: 3, code: 'NEWYEAR20', percent: 20, description: 'Сезонная распродажа', expires: '10.01.2027', used: 0, active: true },
  { id: 4, code: 'OLD2025', percent: 15, description: 'Старая акция (отключена)', expires: '31.12.2025', used: 64, active: false },
]

export const SEED_ZONES: Zone[] = [
  { id: 1, city: 'Душанбе', cost: 15, freeFrom: 1000, days: 'сегодня–завтра' },
  { id: 2, city: 'Худжанд', cost: 25, freeFrom: 1500, days: '1–2 дня' },
  { id: 3, city: 'Бохтар', cost: 30, freeFrom: 1500, days: '2–3 дня' },
  { id: 4, city: 'Куляб', cost: 30, freeFrom: 1500, days: '2–3 дня' },
  { id: 5, city: 'Турсунзаде', cost: 20, freeFrom: 1000, days: '1–2 дня' },
  { id: 6, city: 'Истаравшан', cost: 30, freeFrom: 1500, days: '2–3 дня' },
  { id: 7, city: 'Пенджикент', cost: 35, freeFrom: 1500, days: '2–3 дня' },
  { id: 8, city: 'Хорог', cost: 50, freeFrom: 2000, days: '3–5 дней' },
]

export type AccessStatus = 'active' | 'trial' | 'pending' | 'paused' | 'blocked'

export interface Store {
  id: number
  name: string
  type: 'shop' | 'service' // магазин или услуга
  mainCategory: string
  city: string
  address: string
  phone: string
  owner: string
  emoji: string
  color: string
  rating: number
  commission: number // % платформы с продаж
  plan: string // название тарифа
  planPrice: number // цена тарифа за период, сомони
  access: AccessStatus // доступ к программе: выдан Парвизом или нет
  paidUntil: string // дата в формате ДД.ММ.ГГГГ либо «—»
  lastPayment: string
  joined: string
  platformIncome: number // доход платформы за месяц с этого магазина (подписка + комиссия), с.
  salesMonth: number // продажи магазина за месяц, с.
  /** Доставка по умолчанию для новых товаров магазина, сомони (0 = по городу). */
  deliveryPrice?: number
  // ---- Филиалы (появляются в этапе 3) ----
  /** null = головной магазин, иначе id головного. */
  parentId?: number | null
  isBranch?: boolean
  /** Координаты для «ближайшего филиала» (из справочника адресов). */
  lat?: number | null
  lon?: number | null
  settlementId?: number | null
  /** Адрес филиала из справочника Таджикистана. */
  region?: string | null
  district?: string | null
  settlement?: string | null
  /** Показывать филиалы покупателям (включает продавец). */
  showBranches?: boolean
  /** Разрешить заказы из филиала. */
  acceptBranchOrders?: boolean
  /** Время работы магазина (настройки продавца). */
  workHours?: string
  /** Соцсети для чата из карточки товара: WhatsApp (номер), Facebook, Instagram. */
  whatsapp?: string
  facebook?: string
  instagram?: string
}

export const SEED_STORES: Store[] = [
  { id: 1, name: 'TechnoPlus', type: 'shop', mainCategory: 'elektronika', city: 'Душанбе', address: 'пр. Рудаки, 56', phone: '+992 90 111 22 33', owner: 'Фарход Азизов', emoji: '📱', color: '#2563eb', rating: 4.9, commission: 5, plan: 'Год', planPrice: 1490, access: 'active', paidUntil: '01.09.2027', lastPayment: '01.09.2026', joined: '03.02.2026', platformIncome: 18400, salesMonth: 268000 },
  { id: 2, name: 'Dilnoza Fashion & Beauty', type: 'shop', mainCategory: 'odezhda', city: 'Худжанд', address: 'ул. Ленина, 12', phone: '+992 92 222 33 44', owner: 'Дилноза Рахимова', emoji: '👗', color: '#db2777', rating: 4.8, commission: 7, plan: 'Месяц', planPrice: 149, access: 'active', paidUntil: '28.01.2027', lastPayment: '28.12.2026', joined: '17.03.2026', platformIncome: 9200, salesMonth: 96400 },
  { id: 3, name: 'Barakat Market', type: 'shop', mainCategory: 'produkty', city: 'Душанбе', address: 'мкр. 82, рынок «Баркат»', phone: '+992 90 333 44 55', owner: 'Бахтиёр Салимов', emoji: '🧺', color: '#16a34a', rating: 4.7, commission: 5, plan: 'Месяц', planPrice: 149, access: 'active', paidUntil: '15.01.2027', lastPayment: '15.12.2026', joined: '09.01.2026', platformIncome: 7600, salesMonth: 141000 },
  { id: 4, name: 'HomeComfort', type: 'shop', mainCategory: 'dom', city: 'Душанбе', address: 'ТЦ «Ашан», 2 этаж', phone: '+992 93 444 55 66', owner: 'Комрон Юлдашев', emoji: '🛋️', color: '#d97706', rating: 4.6, commission: 5, plan: 'Пробный 14 дней', planPrice: 0, access: 'trial', paidUntil: '10.01.2027', lastPayment: '—', joined: '27.12.2026', platformIncome: 0, salesMonth: 18300 },
  { id: 5, name: 'SportLife', type: 'shop', mainCategory: 'sport', city: 'Душанбе', address: 'ул. Айни, 31', phone: '+992 90 555 66 77', owner: 'Азиз Тошов', emoji: '🚴', color: '#06b6d4', rating: 4.7, commission: 6, plan: 'Месяц', planPrice: 149, access: 'active', paidUntil: '20.01.2027', lastPayment: '20.12.2026', joined: '21.04.2026', platformIncome: 5400, salesMonth: 58700 },
  { id: 6, name: 'KidsWorld', type: 'shop', mainCategory: 'deti', city: 'Куляб', address: 'ул. Сомони, 8', phone: '+992 90 666 77 88', owner: 'Нигора Муминова', emoji: '🧸', color: '#8b5cf6', rating: 4.9, commission: 7, plan: '3 месяца', planPrice: 399, access: 'active', paidUntil: '02.03.2027', lastPayment: '02.12.2026', joined: '12.05.2026', platformIncome: 6100, salesMonth: 72900 },
  { id: 7, name: 'MotoAuto', type: 'shop', mainCategory: 'avto', city: 'Бохтар', address: 'ул. Вахдат, 44', phone: '+992 92 777 88 99', owner: 'Рустам Каримов', emoji: '🚗', color: '#475569', rating: 4.5, commission: 6, plan: 'Пробный 14 дней', planPrice: 0, access: 'trial', paidUntil: '18.01.2027', lastPayment: '—', joined: '04.01.2027', platformIncome: 0, salesMonth: 9200 },
  { id: 8, name: 'GreenPharm', type: 'shop', mainCategory: 'zdorovie', city: 'Душанбе', address: 'пр. Дружбы народов, 19', phone: '+992 93 888 99 00', owner: 'Малика Сафарова', emoji: '💊', color: '#059669', rating: 4.8, commission: 4, plan: 'Месяц', planPrice: 149, access: 'active', paidUntil: '05.01.2027', lastPayment: '05.12.2026', joined: '30.06.2026', platformIncome: 4300, salesMonth: 112000 },
  { id: 9, name: 'Burger House', type: 'service', mainCategory: 'eda', city: 'Душанбе', address: 'ул. Шевченко, 3', phone: '+992 90 999 00 11', owner: 'Тимур Ашуров', emoji: '🍔', color: '#ea580c', rating: 4.8, commission: 10, plan: 'Пробный 14 дней', planPrice: 0, access: 'trial', paidUntil: '12.01.2027', lastPayment: '—', joined: '29.12.2026', platformIncome: 3100, salesMonth: 46800 },
  { id: 10, name: 'ServicePoint', type: 'service', mainCategory: 'uslugi', city: 'Душанбе', address: 'ул. Н. Карабаева, 25', phone: '+992 98 101 20 30', owner: 'Олег Мирный', emoji: '🔧', color: '#64748b', rating: 4.4, commission: 8, plan: 'Месяц', planPrice: 149, access: 'paused', paidUntil: '01.12.2026', lastPayment: '01.11.2026', joined: '08.08.2026', platformIncome: 0, salesMonth: 0 },
  { id: 11, name: 'KitobShop', type: 'shop', mainCategory: 'knigi', city: 'Душанбе', address: 'пр. Рудаки, 88', phone: '+992 92 202 30 40', owner: 'Сайёидин Назаров', emoji: '📚', color: '#7c3aed', rating: 4.7, commission: 6, plan: 'Год', planPrice: 1490, access: 'active', paidUntil: '18.08.2027', lastPayment: '18.08.2026', joined: '19.02.2026', platformIncome: 3900, salesMonth: 31200 },
  { id: 12, name: 'Florist TJ', type: 'service', mainCategory: 'cveti', city: 'Душанбе', address: 'ул. Айни, 52', phone: '+992 90 303 40 50', owner: 'Шахло Эргашева', emoji: '💐', color: '#e11d48', rating: 4.9, commission: 10, plan: 'Месяц', planPrice: 149, access: 'active', paidUntil: '22.01.2027', lastPayment: '22.12.2026', joined: '14.09.2026', platformIncome: 4800, salesMonth: 39500 },
  { id: 13, name: 'ElectroMir', type: 'shop', mainCategory: 'elektronika', city: 'Душанбе', address: 'ТЦ «Сиёма», пав. 14', phone: '+992 93 404 50 60', owner: 'Руслан Ганиев', emoji: '📟', color: '#0ea5e9', rating: 0, commission: 5, plan: 'Месяц', planPrice: 149, access: 'pending', paidUntil: '—', lastPayment: '—', joined: 'Сегодня', platformIncome: 0, salesMonth: 0 },
  { id: 14, name: 'TaxiSomon', type: 'service', mainCategory: 'uslugi', city: 'Душанбе', address: '— (онлайн-сервис)', phone: '+992 90 505 60 70', owner: 'Дамир Холов', emoji: '🚖', color: '#eab308', rating: 0, commission: 12, plan: 'Месяц', planPrice: 149, access: 'pending', paidUntil: '—', lastPayment: '—', joined: 'Сегодня', platformIncome: 0, salesMonth: 0 },
  { id: 15, name: 'Usta24', type: 'service', mainCategory: 'uslugi', city: 'Душанбе', address: 'мобильный сервис, выезд на дом', phone: '+992 98 606 70 80', owner: 'Жахонгир Мирзоев', emoji: '🛠️', color: '#0891b2', rating: 4.8, commission: 8, plan: 'Пробный 14 дней', planPrice: 0, access: 'trial', paidUntil: '16.01.2027', lastPayment: '—', joined: '02.01.2027', platformIncome: 1200, salesMonth: 9400 },
]

export interface Plan {
  id: string
  name: string
  price: number
  period: string
  badge?: string
  features: string[]
}

export const PLANS: Plan[] = [
  { id: 'trial', name: 'Пробный', price: 0, period: '14 дней', features: ['Панель магазина', 'Товары и заказы', 'Скидки и промокоды'] },
  { id: 'month', name: 'Месяц', price: 149, period: 'каждый месяц', features: ['Всё из «Пробного»', 'До 500 товаров', 'Статистика магазина'] },
  { id: 'quarter', name: '3 месяца', price: 399, period: 'скидка 11%', badge: 'Выгодно', features: ['Всё из «Месяца»', 'Безлимитные товары', 'Приоритет в выдаче'] },
  { id: 'year', name: 'Год', price: 1490, period: 'скидка 17%', badge: 'Лучший выбор', features: ['Всё из «3 месяцев»', 'Личный менеджер', 'Своя страница магазина'] },
]
