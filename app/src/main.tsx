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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
