// Реакция экранов на фоновое обновление кэша.
//
// Гибрид работает так: экран сразу рисуется из кэша (мгновенно), а пока
// пользователь смотрит — программа тихо спрашивает сервер. Если данные
// изменились, прилетает CACHE_EVENT, и этот хук просит экран перечитаться.
// Обновление откладываем на секунду, чтобы не дёргать интерфейс на каждый
// мелкий запрос и не мешать человеку заполнять форму.
import { useEffect, useRef } from 'react'
import { CACHE_EVENT } from './cache'

export function useCacheRefresh(onUpdate: () => void, delayMs = 1200) {
  const callback = useRef(onUpdate)
  callback.current = onUpdate

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const handler = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        callback.current()
      }, delayMs)
    }
    window.addEventListener(CACHE_EVENT, handler)
    // Вернулись на вкладку — проверяем, не устарел ли кэш.
    const onVisible = () => {
      if (document.visibilityState === 'visible') handler()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener(CACHE_EVENT, handler)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [delayMs])
}
