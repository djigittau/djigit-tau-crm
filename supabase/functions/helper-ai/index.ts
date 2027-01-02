// DJIGIT TAU CRM · helper-ai
// Помощник за кнопкой с орлом: Gemini только разбирает вопрос — какой отчёт, период, филиал, товар. Цифры берёт сама CRM
// под правами сотрудника (app/src/helperTopics.ts). В Google уходит только текст вопроса; имена и телефоны из базы в нём закрыты.
// Просят совет или идею (advice) — вторым запросом отвечает сам Gemini, без данных студии: ему видна только переписка о советах.
// Ключ — только в Supabase → Edge Functions → Secrets.
import { createClient } from 'npm:@supabase/supabase-js@2'

const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'] // второй — если первый снят или исчерпан: лимит у каждой модели свой
const TOPICS = ['money', 'expenses', 'payments', 'sales', 'trials', 'leads', 'attendance', 'renewals', 'unpaid', 'students', 'student', 'merch', 'stock', 'absent', 'unmarked', 'shifts', 'tasks', 'advice', 'unknown']
const BY = ['none', 'branch', 'person', 'size']
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (error: string, status = 400) => reply({ error }, status)

// ---------- имена и телефоны ----------
const low = (w: string) => w.toLowerCase().replace(/ё/g, 'е')
const bare = (w: string) => w.replace(/[аеиоуыэюяйь]+$/, '')
// Слово вопроса может стоять в любом падеже: сравниваем основу без окончания.
const stems = (w: string) => [...new Set([w, bare(w), bare(w.replace(/(ами|ями|ого|ому|ой|ей|ом|ем|ым|им|ою|ею|ых|их)$/, ''))])].filter((s) => s.length > 2)
// Обычные слова, которые совпадают с основами имён: месяцы, товары, слова отчётов.
const COMMON = /^(ма[йяею]|мам[аеуы]|мамой|пап[аеуы]|папой|март[аеу]?|август[аеу]?|декабр.*|январ.*|феврал.*|апрел.*|ию[нл].*|сентябр.*|октябр.*|ноябр.*|сам[аыи]?|самы[йе]|самая|дал[аи]?|дай|дан[оаы]?|нас|наши?|наша|мир[ае]?|все[гмх]?о?|всем|кто|как|что|где|кого|кому|есть|был[аио]?|один|одна|день|дня|дней|неделя.*|недел.*|месяц.*|год[аеу]?|сегодня|вчера|завтра|сколько|какой|какая|какие|покажи|скажи|итого|итог|филиал.*|продаж.*|продал.*|оплат.*|доход.*|расход.*|прибыл.*|пробн.*|ученик.*|тренер.*|футбол.*|термос.*|брелок.*|брелк.*|размер.*|мерч.*)$/

type Names = Map<string, Set<string>>
let cache: { at: number; names: Names } | null = null
// deno-lint-ignore no-explicit-any
async function loadNames(admin: any): Promise<Names> {
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.names
  const names: Names = new Map()
  const read = async (table: string, cols: string) => {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from(table).select(cols).order('id').range(from, from + 999)
      if (error) throw error
      for (const row of data) {
        for (const v of Object.values(row)) {
          for (const w of low(String(v ?? '')).match(/\p{L}{3,}/gu) ?? []) {
            const k = bare(w).length > 2 ? bare(w) : w
            names.set(k, (names.get(k) ?? new Set()).add(w))
          }
        }
      }
      if (data.length < 1000) return
    }
  }
  await Promise.all([read('students', 'full_name'), read('parents', 'full_name'), read('profiles', 'full_name'), read('trial_leads', 'parent_name, child_name')])
  cache = { at: Date.now(), names }
  return names
}
function mask(q: string, names: Names, keep: Set<string>) {
  const found: string[][] = []
  const text = q
    .replace(/\S+@\S+/g, '[ПОЧТА]')
    .replace(/\+?\d[\d\s()-]{8,}\d/g, (m) => ([10, 11, 12].includes(m.replace(/\D/g, '').length) ? '[ТЕЛЕФОН]' : m))
    .replace(/\p{L}{3,}/gu, (w) => {
      const l = low(w)
      if (COMMON.test(l) || stems(l).some((s) => keep.has(s))) return w
      const hit = stems(l).flatMap((s) => [...(names.get(s) ?? [])])
      if (!hit.length) return w
      found.push([...new Set(hit)])
      return '[ИМЯ]'
    })
  return { text, found }
}

// ---------- разбор вопроса ----------
const RULES = `Ты разбираешь вопрос сотрудника студии танцев к её CRM. Сам на вопрос не отвечай. Верни JSON: какой отчёт открыть и с какими фильтрами.
topic:
money — выручка, доход, прибыль, сколько денег пришло или заработали
expenses — расходы, траты, аренда, сколько ушло на зарплаты в целом
payments — оплаты: сколько оплат, чем платили (Kaspi, наличные)
sales — продажи абонементов, кто из менеджеров сколько продал
trials — пробные занятия: сколько пришло, купило, отказалось
leads — новые заявки
attendance — посещаемость, сколько ходило
renewals — у кого заканчивается абонемент, кому продлевать
unpaid — кто не оплатил месяц, должники, долги
students — сколько учеников, сколько новых, замороженных, ушедших
student — вопрос об одном ученике: его абонемент, оплаты, посещения, данные
merch — продажи мерча: футболки, термосы, брелоки, размеры, прибыль по мерчу
stock — остаток мерча, предзаказы, поставки
absent — кто давно не ходит
unmarked — какие занятия тренеры не отметили
shifts — кто сейчас на смене
tasks — поручения и задачи
advice — совет, идея или разговор, а не данные базы: как продвинуть студию, привлечь учеников, что улучшить в CRM, придумай пост, объясни, приветствие
unknown — всё остальное, просьбы что-то изменить, удалить или отправить, зарплата одного сотрудника
Если спрашивают, сколько продал или продала [ИМЯ], это sales. [ИМЯ] — закрытое имя человека.
from, to — период включительно, ГГГГ-ММ-ДД. Назван месяц, неделя или день — заполни обязательно для любого topic. Период не назван — пустые строки. Месяц без года — ближайший прошедший или текущий. Неделя начинается с понедельника.
branch — филиал из списка, если назван. by — branch, если просят по филиалам или сравнить филиалы; person, если по людям; size, если мерч по размерам; иначе none.
item — товар из списка, если назван. size — размер, если назван. Не названо — пустая строка.
follow — true, если дан предыдущий вопрос и новый его продолжает или уточняет («а в ноябре?», «а по Айнабулаку?», «а пробных?»). Тогда всё, что в новом вопросе не названо, возьми из предыдущего. Самостоятельный вопрос — follow false, и предыдущий не учитывай. Предыдущий topic advice, а новый вопрос о том же («подробнее», «распиши первый пункт», «а дешевле?») — снова advice.
Пример: «сколько футболок 130 продали в декабре» — topic merch, from и to — весь декабрь, by none, item Футболка, size 130.`

const ADVISER = `Ты помощник студии кавказского танца «Джигит Тау» в Казахстане (дети и взрослые, группы, пробные занятия, абонементы на месяц, мерч). Говоришь с её сотрудником, по-русски, просто и по делу. Даёшь советы: продвижение, работа с учениками и родителями, тренеры, продажи, тексты постов, развитие CRM.
В CRM студии уже есть: ученики, группы, расписание, посещаемость, пробные, оплаты, напоминания о продлении, задачи, смены, зарплаты, финансы, мерч с предзаказами, отчёты.
Правила:
- Ответ до 120 слов, его читают вслух: без таблиц, звёздочек и решёток. Пункты — с новой строки, «1.», «2.».
- Конкретные шаги, которые можно начать на этой неделе, сначала самый полезный.
- Данных студии у тебя нет. Не придумывай её цифры, имена и события. Если для совета нужны цифры, предложи спросить у помощника, например: «Сколько пробных было в декабре?».
- Ты ничего не меняешь и не отправляешь, не говори, что сделал. Не обещай точный результат.
- [ИМЯ] и [ТЕЛЕФОН] — скрытые данные, в ответе их не пиши.`

const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма[йяею](?!\\p{L})', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'].map((m) => new RegExp(`(?<!\\p{L})${m}`, 'u'))
// deno-lint-ignore no-explicit-any
const one = (list: string[], v: any): string | null => list.find((x) => low(x) === low(String(v ?? ''))) ?? null
const day = (v: unknown) => (typeof v === 'string' && /^20\d\d-\d\d-\d\d$/.test(v) && !isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v) ? v : null)

async function gemini<T>(key: string, system: string, contents: unknown[], generationConfig: unknown, ms: number, read: (text: string) => T): Promise<{ ok: T } | { limit: string }> {
  let limit = '' // '' — не в лимите дело
  for (const model of MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }), signal: AbortSignal.timeout(ms) })
      if (!r.ok) {
        const why = await r.text()
        if (r.status === 429) limit = /PerDay/i.test(why) ? 'day' : limit || 'minute'
        console.error('gemini', model, r.status, why.match(/"quota(Id|Value)": "[^"]+"/g)?.join(' ') ?? '')
        continue
      }
      return { ok: read((await r.json()).candidates[0].content.parts.map((x: { text?: string }) => x.text ?? '').join('')) }
    } catch (e) {
      console.error('gemini', model, e instanceof Error ? e.name : 'error')
    }
  }
  return { limit }
}
const busy = (limit: string) =>
  limit ? fail(limit === 'day' ? 'Бесплатный лимит вопросов на сегодня исчерпан' : 'Слишком много вопросов подряд, подождите минуту', 429) : fail('Gemini сейчас не отвечает', 502)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Метод не поддерживается', 405)
  const url = Deno.env.get('SUPABASE_URL')!
  const asUser = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } }, auth: { persistSession: false } })
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })

  const { data: u } = await asUser.auth.getUser()
  if (!u?.user) return fail('Нужен вход', 401)
  const { data: me } = await admin.from('profiles').select('role, status').eq('id', u.user.id).maybeSingle()
  if (me?.status !== 'active' || !['director', 'manager', 'admin'].includes(me.role)) return fail('Помощник вам недоступен', 403)

  const input = await req.json().catch(() => null)
  const q = String(input?.q ?? '').trim()
  if (!q || q.length > 300) return fail('Вопрос должен быть от 1 до 300 знаков')
  const key = Deno.env.get('GEMINI_API_KEY') ?? Deno.env.get('Gimine key') // ключ сохранён под вторым именем
  if (!key) return fail('Ключ Gemini не задан', 503)

  const [names, br, it] = await Promise.all([loadNames(admin), admin.from('branches').select('name').eq('is_active', true), admin.from('merch_items').select('name')]).catch(() => [null, null, null])
  // Без списка имён закрыть их нельзя — тогда в Google ничего не отправляем.
  if (!names || !br?.data || !it?.data) return fail('Не удалось подготовить вопрос', 503)
  const branches: string[] = br.data.map((b: { name: string }) => b.name)
  const items: string[] = [...new Set<string>(it.data.map((i: { name: string }) => i.name))]
  const keep = new Set([...branches, ...items].flatMap((n) => low(n).match(/\p{L}{3,}/gu) ?? []).flatMap(stems))
  const { text, found } = mask(q, names, keep)

  // Прошлый вопрос приходит уже разобранным: пропускаем только известные значения, без имён и своего текста.
  const p = input?.prev
  const prev = p && TOPICS.includes(p.topic) ? JSON.stringify({ topic: p.topic, from: day(p.from) ?? '', to: day(p.to) ?? '', branch: one(branches, p.branch) ?? '', by: one(BY, p.by) ?? 'none', item: one(items, p.item) ?? '', size: /^[\p{L}\d]{1,10}$/u.test(p.size ?? '') ? p.size : '' }) : 'нет'

  const now = new Date()
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Almaty' })
  const weekday = now.toLocaleDateString('ru-RU', { timeZone: 'Asia/Almaty', weekday: 'long' })
  const S = { type: 'STRING' }
  const r = await gemini(
    key,
    `${RULES}\nСегодня ${today}, ${weekday}.\nФилиалы: ${branches.join(', ')}.\nТовары: ${items.join(', ')}.\nПредыдущий вопрос: ${prev}.`,
    [{ role: 'user', parts: [{ text }] }],
    {
      temperature: 0,
      maxOutputTokens: 400,
      responseMimeType: 'application/json',
      responseSchema: { type: 'OBJECT', required: ['topic', 'from', 'to', 'branch', 'by', 'item', 'size', 'follow'], properties: { topic: { ...S, enum: TOPICS }, from: S, to: S, branch: S, by: { ...S, enum: BY }, item: S, size: S, follow: { type: 'BOOLEAN' } } },
    },
    8000,
    (t) => JSON.parse(t),
  )
  if ('limit' in r) return busy(r.limit)
  const a = r.ok

  let advice: string | null = null
  if (a.topic === 'advice') {
    // Переписка о советах: ответы с цифрами CRM приложение сюда не кладёт, имена закрываем и здесь.
    const chat = (Array.isArray(input.chat) ? input.chat.slice(-6) : []).map((m: { who?: string; text?: string }) => ({ role: m?.who === 'u' ? 'user' : 'model', parts: [{ text: mask(String(m?.text ?? '').slice(0, 1500), names, keep).text }] }))
    const w = await gemini(key, ADVISER, [...chat, { role: 'user', parts: [{ text }] }], { temperature: 0.7, maxOutputTokens: 900 }, 15000, (t) => t.replace(/[*#`]/g, '').trim())
    if ('limit' in w) return busy(w.limit)
    if (!w.ok) return busy('')
    advice = w.ok
  }

  let from = day(a.from)
  let to = day(a.to)
  // Модель иногда пропускает названный месяц — тогда считаем его сами.
  const named = MONTHS.flatMap((m, i) => (m.test(low(text)) ? [i + 1] : []))
  if (!from && !to && named.length === 1) {
    const [y, m] = today.split('-').map(Number)
    const year = Number(/20\d\d/.exec(text)?.[0] ?? (named[0] > m ? y - 1 : y))
    from = new Date(Date.UTC(year, named[0] - 1, 1)).toISOString().slice(0, 10)
    to = new Date(Date.UTC(year, named[0], 0)).toISOString().slice(0, 10)
  }
  return reply({
    topic: TOPICS.includes(a.topic) ? a.topic : 'unknown',
    ...(from && to && from <= to ? { from, to } : { from: null, to: null }),
    branch: one(branches, a.branch),
    by: /филиал(ам|ы|ах)(?!\p{L})/u.test(low(text)) ? 'branch' : ['branch', 'person', 'size'].includes(a.by) ? a.by : null,
    item: one(items, a.item),
    size: String(a.size ?? '').trim().slice(0, 10) || null,
    names: found,
    follow: prev !== 'нет' && a.follow === true,
    advice,
    sent: text, // что ушло в Google
  })
})
