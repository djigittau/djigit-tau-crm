// Бесплатный голос телефона (Web Speech API). Не поддерживается — остаётся текст.
const synth = 'speechSynthesis' in window ? window.speechSynthesis : null
let run = 0 // номер озвучки: события прерванной не трогают новую
let keep: SpeechSynthesisUtterance[] = [] // без ссылки браузер может выбросить фразу до конца

/** iPhone озвучивает ответ, пришедший позже, только если голос уже запускали прямо по нажатию. Звать из обработчика нажатия. */
export function unlock() {
  if (!synth || synth.speaking || synth.pending) return
  const u = new SpeechSynthesisUtterance(' ')
  u.volume = 0
  synth.speak(u)
}

/** onEnd(false) — голос так и не начался. */
export function speak(text: string, onEnd?: (ok: boolean) => void) {
  const id = ++run
  if (!synth) return onEnd?.(false)
  let started = false
  let done = false
  const finish = (ok: boolean) => {
    if (done || id !== run) return
    done = true
    onEnd?.(ok)
  }
  // Длинный текст браузер обрывает на полуслове, поэтому читаем по предложениям.
  const parts = (text.replace(/₸/g, 'тенге').replace(/ — /g, ', ').match(/[^.!?\n]+(?:[.!?]+(?!\s|$)[^.!?\n]*)*[.!?]*/g) ?? []).map((x) => x.trim()).filter((x) => /[\p{L}\d]/u.test(x))
  const ru = synth.getVoices().find((v) => v.lang?.toLowerCase().startsWith('ru'))
  const busy = synth.speaking || synth.pending
  if (busy) synth.cancel()
  const start = () => {
    if (id !== run) return
    keep = parts.map((part, i) => {
      const u = new SpeechSynthesisUtterance(part)
      u.lang = 'ru-RU'
      if (ru) u.voice = ru
      u.onstart = () => { started = true }
      u.onerror = () => finish(started)
      if (i === parts.length - 1) u.onend = () => finish(true)
      return u
    })
    try {
      synth.resume()
      for (const u of keep) synth.speak(u)
    } catch {
      return finish(false) // сбой голоса не должен ломать ответ
    }
    setTimeout(() => {
      if (!started) finish(false)
    }, 3000)
  }
  // Safari теряет фразу, сказанную сразу после cancel(). Без cancel говорим тут же: нажатие ещё «действует».
  if (busy) setTimeout(start, 120)
  else start()
}
export function hush() {
  run++
  if (synth?.speaking || synth?.pending) synth.cancel() // лишний cancel в Safari глушит следующую фразу
}

// Микрофон: пишем звук сами (WAV 16 кГц) — так он работает в любом браузере, а не только там, где есть распознавание речи.
const RATE = 16000
const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
export const canListen = !!AC && !!navigator.mediaDevices?.getUserMedia

/** base64 WAV, 16 бит, моно. Частоту снижаем усреднением соседних отсчётов. */
function wav(chunks: Float32Array[], rate: number) {
  const all = new Float32Array(chunks.reduce((t, c) => t + c.length, 0))
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.length
  }
  const step = rate / RATE
  const n = Math.floor(all.length / step)
  const v = new DataView(new ArrayBuffer(44 + n * 2))
  const str = (o: number, x: string) => [...x].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + n * 2, true)
  str(8, 'WAVEfmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, RATE, true)
  v.setUint32(28, RATE * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  str(36, 'data')
  v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step)
    const b = Math.max(a + 1, Math.floor((i + 1) * step))
    let sum = 0
    for (let k = a; k < b; k++) sum += all[k]
    v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sum / (b - a))) * 32767, true)
  }
  const bytes = new Uint8Array(v.buffer)
  let out = ''
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(out)
}

/** Пишет одну фразу: сама заканчивает после паузы. onHear — услышали голос; onEnd: запись либо error — что сказать человеку. Звать по нажатию. */
export function listen(onHear: () => void, onEnd: (audio: string, error: string) => void) {
  hush()
  unlock()
  const ctx = new AC!()
  void ctx.resume() // Safari: только внутри нажатия
  const chunks: Float32Array[] = []
  let stream: MediaStream | null = null
  let done = false
  let total = 0 // секунд записи
  let quiet = 0 // секунд тишины после голоса
  let loud = 0 // секунд голоса
  let floor = 0.01 // уровень шума в комнате
  const close = () => {
    done = true
    stream?.getTracks().forEach((t) => t.stop())
    void ctx.close().catch(() => {})
  }
  const finish = (error = '', force = false) => {
    if (done) return
    const rate = ctx.sampleRate
    close()
    const ok = !error && total > 0.4 && (force || loud > 0.2)
    onEnd(ok ? wav(chunks, rate) : '', error || (ok ? '' : 'Ничего не расслышал. Нажмите микрофон и скажите ещё раз.'))
  }
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(
    (s) => {
      stream = s
      if (done) return s.getTracks().forEach((t) => t.stop()) // успели нажать «Отмена»
      // shortcut: ScriptProcessor устарел, но есть во всех Safari; AudioWorklet — если его уберут
      const node = ctx.createScriptProcessor(4096, 1, 1)
      node.onaudioprocess = (e) => {
        if (done) return
        const x = e.inputBuffer.getChannelData(0)
        chunks.push(new Float32Array(x))
        const sec = x.length / ctx.sampleRate
        total += sec
        const level = Math.sqrt(x.reduce((t, v) => t + v * v, 0) / x.length)
        floor = Math.min(Math.max(level, 0.002), floor * 1.02)
        if (level > Math.max(0.01, floor * 3)) {
          loud += sec
          quiet = 0
          if (loud > 0.2) onHear()
        } else if (loud > 0.2) quiet += sec
        if (quiet > 1.5 || total > 20) finish()
        else if (total > 7 && loud <= 0.2) finish()
      }
      ctx.createMediaStreamSource(s).connect(node)
      node.connect(ctx.destination)
      void ctx.resume()
    },
    (e: Error) => finish(e.name === 'NotAllowedError' ? 'Микрофон не разрешён. Разрешите его для этого сайта в настройках браузера.' : 'Микрофон не найден или занят другим приложением. Напишите вопрос текстом.'),
  )
  return {
    /** Закончить и отправить, не дожидаясь паузы. */
    stop: () => finish('', true),
    cancel: close,
  }
}
