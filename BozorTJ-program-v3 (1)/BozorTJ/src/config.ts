// Публичная конфигурация BozorTJ для клиента.
// Эти ключи безопасны для кода — доступ на сервере защищается RLS (как в Smart Maktab).
// Заполните после создания проекта Supabase (Project Settings → API).

export const SUPABASE_URL = 'https://CHANGE-ME.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_CHANGE_ME';

// Производственный конфиг убирает демо-данные: при наличии ключей приложение
// идёт в «серверный» режим (заказы, оплата, подписка), без них — демо-режим.
export const IS_LIVE_MODE = SUPABASE_URL.startsWith('https://') && !SUPABASE_URL.includes('CHANGE-ME');
