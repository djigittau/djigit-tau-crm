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

// Речь в текст — распознавание телефона или браузера (Chrome, Safari). Нет его — микрофон не показываем.
type Rec = { lang: string; interimResults: boolean; start(): void; stop(): void; abort(): void; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onerror: (e: { error: string }) => void; onend: () => void }
const Recognition = ((w) => w.SpeechRecognition ?? w.webkitSpeechRecognition)(window as unknown as Record<string, (new () => Rec) | undefined>)
export const canListen = !!Recognition

/** Слушает одну фразу. onEnd: текст, либо error — что сказать человеку ('' — он сам отменил). */
export function listen(onText: (t: string) => void, onEnd: (text: string, error: string) => void) {
  hush()
  unlock()
  const r = new Recognition!()
  let text = ''
  let error = ''
  let done = false
  const finish = () => {
    if (!done) onEnd(text.trim(), error)
    done = true
  }
  r.lang = 'ru-RU'
  r.interimResults = true
  r.onresult = (e) => onText((text = Array.from(e.results, (x) => x[0].transcript).join(' ')))
  r.onerror = (e) => {
    text = ''
    error = e.error === 'not-allowed' ? 'Микрофон не разрешён. Разрешите его для этого сайта в настройках браузера.' : e.error === 'no-speech' ? 'Ничего не расслышал. Нажмите микрофон и скажите ещё раз.' : e.error === 'aborted' ? '' : 'Распознавание речи сейчас недоступно. Напишите вопрос текстом.'
  }
  r.onend = () => {
    if (!text && !error) error = 'Ничего не расслышал. Нажмите микрофон и скажите ещё раз.'
    finish()
  }
  try {
    r.start()
  } catch {
    error = 'Распознавание речи сейчас недоступно. Напишите вопрос текстом.'
    finish()
  }
  return {
    stop: () => r.stop(),
    cancel: () => {
      done = true
      r.abort()
    },
  }
}
