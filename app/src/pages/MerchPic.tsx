import type { ReactNode } from 'react'

// Рисунки товаров с орлом — показываются, пока нет фото.
export const MERCH_KINDS = ['Футболка', 'Худи', 'Бутылка', 'Кепка', 'Шопер', 'Брелок', 'Другое']
const st = { fill: '#1b1b1f', stroke: '#57503f', strokeWidth: 1.6, strokeLinejoin: 'round' } as const
const ln = { fill: 'none', stroke: '#57503f', strokeWidth: 1.4 }
const Eagle = ({ x, y, w }: { x: number; y: number; w: number }) => <image href="eagle.png" x={x} y={y} width={w} height={w * 0.313} />
const Brand = ({ x, y, s }: { x: number; y: number; s: number }) => (
  <text x={x} y={y} textAnchor="middle" fontFamily="Unbounded" fontWeight="700" fontSize={s} fill="#e4c77a" letterSpacing=".6">
    DJIGIT TAU
  </text>
)
const PICS: Record<string, ReactNode> = {
  Футболка: (
    <>
      <path {...st} d="M42 14 18 25 6 49l17 8 6-10v61h62V47l6 10 17-8-12-24-24-11c-4 9-32 9-36 0Z"/><path {...ln} d="M42 14c4 14 32 14 36 0"/><Eagle x={37} y={45} w={46} /><Brand x={60} y={68} s={5.2} />
    </>
  ),
  Худи: (
    <>
      <path {...st} d="M42 20 22 30 8 84l15 5 6-24v45h62V65l6 24 15-5-14-54-20-10Z"/><path {...st} d="M40 24c0-20 40-20 40 0 0 9-11 16-20 18-9-2-20-9-20-18Z"/><path {...ln} d="M54 40v13M66 40v13M42 104l5-20h26l5 20Z"/><Eagle x={38} y={55} w={44} /><Brand x={60} y={77} s={5} />
    </>
  ),
  Бутылка: (
    <>
      <rect {...st} x="49" y="6" width="22" height="14" rx="4"/><path {...st} d="M48 20h24c0 9 10 10 10 22v64a8 8 0 0 1-8 8H46a8 8 0 0 1-8-8V42c0-12 10-13 10-22Z"/><path d="M44 46v56" stroke="#4a4a52" strokeWidth="3" strokeLinecap="round"/><path stroke="#c9a44c" strokeWidth="2" d="M38 42h44M38 100h44"/><Eagle x={42.5} y={58} w={37} /><Brand x={61} y={79} s={4.3} />
    </>
  ),
  Кепка: (
    <>
      <path {...st} d="M20 74c0-30 16-46 40-46s40 16 40 46c-24-8-56-8-80 0Z"/><path {...st} d="M20 74c24-9 56-9 80 0 9 5 12 11 12 15-30-9-74-9-104 0 0-4 3-10 12-15Z"/><circle cx="60" cy="27" r="3" fill="#c9a44c"/><Eagle x={37} y={44} w={46} />
    </>
  ),
  Шопер: (
    <>
      <path d="M42 44V26c0-22 36-22 36 0v18" fill="none" stroke="#c9a44c" strokeWidth="4"/><path d="M24 40h72l6 72H18Z" fill="#e9dfc8" stroke="#a8986f" strokeWidth="1.6"/><g style={{ filter: 'brightness(.55) saturate(1.5)' }}><Eagle x={34} y={60} w={52} /><Brand x={60} y={88} s={6} /></g>
    </>
  ),
  Брелок: (
    <>
      <circle cx="60" cy="19" r="14" fill="none" stroke="#c9a44c" strokeWidth="4"/><g fill="none" stroke="#c9a44c" strokeWidth="2.6"><rect x="56.5" y="31" width="7" height="11" rx="3.5"/><rect x="56.5" y="39" width="7" height="11" rx="3.5"/></g><circle {...st} cx="60" cy="81" r="33"/><circle cx="60" cy="81" r="28.5" fill="none" stroke="#c9a44c" strokeWidth="1.6"/><Eagle x={37} y={69} w={46} /><Brand x={60} y={93} s={5} />
    </>
  ),
  Другое: (
    <>
      <path {...st} d="M14 40 60 20l46 20v46l-46 20-46-20Z"/><path {...ln} d="m14 40 46 20 46-20M60 60v46"/><path d="M60 68v22M49 79h22" stroke="#e4c77a" strokeWidth="5" strokeLinecap="round"/>
    </>
  ),
}
export const MerchPic = ({ kind }: { kind: string }) => (
  <svg viewBox="0 0 120 120" aria-hidden="true">
    {PICS[kind] ?? PICS['Другое']}
  </svg>
)
