// DJIGIT TAU CRM · helper-voice
// Микрофон помощника: запись вопроса (WAV) → текст через Gemini. Запись нигде не сохраняется, но уходит в Google как есть: имена в ней не скрыть.
// Текст возвращается в приложение, дальше обычный путь через helper-ai. Отдельная функция, чтобы звук не смешивался с данными CRM.
import { createClient } from 'npm:@supabase/supabase-js@2'

const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite']
const MAX = 1_000_000 // ~23 секунды WAV 16 кГц в base64; приложение пишет до 20
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const fail = (error: string, status = 400) => reply({ error }, status)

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
  const key = Deno.env.get('GEMINI_API_KEY') ?? Deno.env.get('Gimine key')
  if (!key) return fail('Ключ Gemini не задан', 503)

  const data = (await req.json().catch(() => null))?.audio
  if (typeof data !== 'string' || !data.startsWith('UklGR')) return fail('Нет записи')
  if (data.length > MAX) return fail('Запись слишком длинная', 413)
  const { data: br } = await admin.from('branches').select('name').eq('is_active', true)

  // Кроме филиалов слов не подсказывать: модель начинает «слышать» подсказанное.
  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: `Запиши слово в слово русскую речь из записи. Пиши только то, что слышно: не перефразируй, не додумывай, не отвечай. Числа цифрами. Если речи нет или слов не разобрать, верни пустую строку. Филиалы студии пишутся так: ${(br ?? []).map((b: { name: string }) => b.name).join(', ')}.` }] },
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data } }] }],
    generationConfig: { temperature: 0, maxOutputTokens: 300, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', required: ['text'], properties: { text: { type: 'STRING' } } } },
  })
  let limit = ''
  for (const model of MODELS) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body, signal: AbortSignal.timeout(12000) })
      if (!r.ok) {
        const why = await r.text()
        if (r.status === 429) limit = /PerDay/i.test(why) ? 'day' : limit || 'minute'
        console.error('gemini voice', model, r.status)
        continue
      }
      return reply({ text: String(JSON.parse((await r.json()).candidates[0].content.parts[0].text).text ?? '').trim().slice(0, 300) })
    } catch (e) {
      console.error('gemini voice', model, e instanceof Error ? e.name : 'error')
    }
  }
  if (limit) return fail(limit === 'day' ? 'Бесплатный лимит вопросов на сегодня исчерпан' : 'Слишком много вопросов подряд, подождите минуту', 429)
  return fail('Не получилось распознать речь', 502)
})
