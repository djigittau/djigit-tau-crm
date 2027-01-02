import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'

// Таблицы с классом auto на телефоне показываются карточками: каждой ячейке — подпись из заголовка столбца.
new MutationObserver(() => {
  for (const td of document.querySelectorAll<HTMLTableCellElement>('table.auto td:not([data-l])')) {
    let i = 0
    for (let p = td.previousElementSibling as HTMLTableCellElement | null; p; p = p.previousElementSibling as HTMLTableCellElement | null) i += p.colSpan
    td.dataset.l = td.closest('table')?.tHead?.rows[0]?.cells[i]?.textContent?.trim() ?? ''
  }
}).observe(document.body, { childList: true, subtree: true })

// Автообновление: телефон держит старую страницу в кэше. При возврате в приложение и раз в 5 минут
// сверяем имя сборки с сайтом (без кэша); вышла новая — перезагружаем.
const myBuild = document.querySelector<HTMLScriptElement>('script[src*="assets/index-"]')?.src.split('/').pop()
const checkBuild = async () => {
  try {
    const html = await (await fetch('./?v=' + Date.now(), { cache: 'no-store' })).text()
    const live = html.match(/assets\/(index-[\w-]+\.js)/)?.[1]
    if (myBuild && live && live !== myBuild) location.replace(`./?v=${Date.now()}${location.hash}`) // ?v= — мимо кэша, страница остаётся та же
  } catch {
    /* нет сети — проверим позже */
  }
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && checkBuild())
setInterval(checkBuild, 5 * 60_000)
window.addEventListener('check-build', checkBuild) // открыли помощника: он меняется чаще всего, старая страница его не понимает

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
