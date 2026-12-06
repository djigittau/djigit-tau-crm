// DJIGIT TAU CRM · whatsapp — WhatsApp через официальный Meta Cloud API.
//
// Вызовы:
//   GET  ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…  — проверка webhook при подключении в Meta
//   POST (заголовок X-Hub-Signature-256)                          — webhook Meta: входящие сообщения и статусы
//   POST {"trial_id":"…","text":"…"} (токен сотрудника)           — отправить клиенту из карточки пробника
//
// Секреты (Supabase → Edge Functions → Secrets):
//   WA_TOKEN        — постоянный токен System User (whatsapp_business_messaging)
//   WA_PHONE_ID     — Phone Number ID номера студии
//   WA_APP_SECRET   — App Secret приложения Meta (проверка подписи webhook)
//   WA_VERIFY_TOKEN — любая строка, та же вписывается в Meta → Webhooks → Verify token
// Функция развёрнута без проверки JWT (webhook Meta приходит без него); сотрудника проверяем сами.
import { createClient } from 'npm:@supabase/supabase-js@2'

const env = (k: string) => Deno.env.get(k) ?? ''
const GRAPH = 'https://graph.facebook.com/v21.0'
const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } })

function normPhone(p: string) {
  let d = (p ?? '').replace(/\D/g, '')
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1)
  if (d.length === 10) d = '7' + d
  return d
}

async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false
  let x = 0
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return x === 0
}

// Пробник по номеру: последняя заявка этого родителя; нет — создаём заявку «из WhatsApp» без филиала (её разберёт офис).
async function leadFor(phone: string, name: string) {
  const { data: parent } = await db.from('parents').select('id').eq('phone_norm', phone).maybeSingle()
  if (parent) {
    const { data: t } = await db.from('trial_leads').select('id').eq('parent_id', parent.id).order('created_at', { ascending: false }).limit(1).maybeSingle()
    if (t) return t.id as string
  }
  const { data: t, error } = await db
    .from('trial_leads')
    .insert({ child_name: name || 'Клиент WhatsApp', parent_name: name || null, phone: '+' + phone, source: 'WhatsApp', manager_id: null, comment: 'Написал в WhatsApp' })
    .select('id')
    .single()
  if (error) throw error
  return t.id as string
}

const TYPE_LABEL: Record<string, string> = { image: '[фото]', video: '[видео]', audio: '[голосовое]', document: '[файл]', sticker: '[стикер]', location: '[геолокация]', contacts: '[контакт]' }

async function webhook(raw: string) {
  const body = JSON.parse(raw)
  for (const entry of body.entry ?? [])
    for (const ch of entry.changes ?? []) {
      const v = ch.value ?? {}
      const names = new Map<string, string>((v.contacts ?? []).map((c: { wa_id: string; profile?: { name?: string } }) => [c.wa_id, c.profile?.name ?? '']))
      for (const m of v.messages ?? []) {
        const phone = normPhone(m.from)
        const text =
          m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ??
          (m.image?.caption || m.video?.caption || m.document?.caption || TYPE_LABEL[m.type] || `[${m.type}]`)
        const lead = await leadFor(phone, names.get(m.from) ?? '')
        const { error } = await db.from('wa_messages').upsert(
          { trial_lead_id: lead, phone, direction: 'in', body: text, wa_msg_id: m.id, status: 'received', created_at: new Date(Number(m.timestamp) * 1000).toISOString() },
          { onConflict: 'wa_msg_id', ignoreDuplicates: true },
        )
        if (error) throw error
      }
      for (const s of v.statuses ?? []) {
        if (!['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue
        const err = s.errors?.[0]
        await db.from('wa_messages').update({ status: s.status, error: err ? `${err.code}: ${err.title ?? err.message ?? ''}` : null }).eq('wa_msg_id', s.id)
      }
    }
}

const SEND_ERRORS: Record<number, string> = {
  131047: 'Прошло больше 24 часов с последнего сообщения клиента. Первым WhatsApp разрешает писать только по одобренному шаблону.',
  131026: 'Номер не зарегистрирован в WhatsApp.',
  131030: 'Номер не добавлен в список тестовых получателей (тестовый номер Meta).',
  190: 'Токен WhatsApp недействителен. Обновите WA_TOKEN в секретах.',
}

async function send(req: Request) {
  if (!env('WA_TOKEN') || !env('WA_PHONE_ID')) return json({ error: 'WhatsApp не подключён: нет секретов WA_TOKEN и WA_PHONE_ID' }, 400)
  const asUser = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    auth: { persistSession: false },
  })
  const { data: u } = await asUser.auth.getUser()
  if (!u?.user) return json({ error: 'Нужен вход' }, 401)
  const { trial_id, text } = await req.json().catch(() => ({}))
  const msg = String(text ?? '').trim()
  if (!trial_id || !msg) return json({ error: 'Пустое сообщение' }, 400)
  if (msg.length > 4096) return json({ error: 'Сообщение длиннее 4096 символов' }, 400)
  // RLS: пробник доступен этому сотруднику — значит, ему можно писать клиенту.
  const { data: lead } = await asUser.from('trial_leads').select('id, phone').eq('id', trial_id).maybeSingle()
  if (!lead) return json({ error: 'Нет доступа к пробнику' }, 403)
  const phone = normPhone(lead.phone ?? '')
  if (phone.length < 11) return json({ error: 'У пробника нет номера телефона' }, 400)

  const r = await fetch(`${GRAPH}/${env('WA_PHONE_ID')}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('WA_TOKEN')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: msg } }),
  })
  const out = await r.json().catch(() => ({}))
  if (!r.ok) {
    const e = out.error ?? {}
    return json({ error: SEND_ERRORS[e.code] ?? `WhatsApp: ${e.error_data?.details ?? e.message ?? r.status}` }, 400)
  }
  const { error } = await db
    .from('wa_messages')
    .insert({ trial_lead_id: lead.id, phone, direction: 'out', body: msg, wa_msg_id: out.messages?.[0]?.id ?? null, status: 'sent', author_id: u.user.id })
  if (error) return json({ error: error.message }, 500)
  return json({ ok: true })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const url = new URL(req.url)
  try {
    if (req.method === 'GET') {
      const ok = env('WA_VERIFY_TOKEN') && url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === env('WA_VERIFY_TOKEN')
      return ok ? new Response(url.searchParams.get('hub.challenge') ?? '') : new Response('forbidden', { status: 403 })
    }
    if (req.method !== 'POST') return json({ error: 'Метод не поддерживается' }, 405)
    const sig = req.headers.get('x-hub-signature-256')
    if (sig) {
      const raw = await req.text()
      if (!env('WA_APP_SECRET') || !safeEqual(sig, 'sha256=' + (await hmacHex(env('WA_APP_SECRET'), raw)))) return new Response('bad signature', { status: 401 })
      await webhook(raw)
      return new Response('ok')
    }
    return await send(req)
  } catch (e) {
    console.error(e)
    return json({ error: e instanceof Error ? e.message : String(e) }, 500)
  }
})
