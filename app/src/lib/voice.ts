// Бесплатный голос телефона (Web Speech API). Не поддерживается — остаётся текст.
export function speak(text: string, onEnd?: () => void) {
  if (!('speechSynthesis' in window)) return onEnd?.()
  try {
    const u = new SpeechSynthesisUtterance(text.replace(/₸/g, 'тенге').replace(/ — /g, ', '))
    u.lang = 'ru-RU'
    const ru = speechSynthesis.getVoices().find((v) => v.lang?.startsWith('ru'))
    if (ru) u.voice = ru
    speechSynthesis.cancel()
    u.onend = u.onerror = () => onEnd?.()
    speechSynthesis.speak(u)
  } catch {
    onEnd?.()
    /* голос не поддерживается — остаётся текст */
  }
}

export function hush() {
  if ('speechSynthesis' in window) speechSynthesis.cancel()
}

// Речь в текст — распознавание телефона или браузера (Chrome, Safari). Нет его — микрофон не показываем.
type Rec = { lang: string; interimResults: boolean; start(): void; stop(): void; abort(): void; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onerror: (e: { error: string }) => void; onend: () => void }
const Recognition = ((w) => w.SpeechRecognition ?? w.webkitSpeechRecognition)(window as unknown as Record<string, (new () => Rec) | undefined>)
export const canListen = !!Recognition

/** Слушает одну фразу. onEnd: текст, либо error — что сказать человеку ('' — он сам отменил). */
export function listen(onText: (t: string) => void, onEnd: (text: string, error: string) => void) {
  hush()
  // Safari озвучивает ответ, только если голос уже запускали по нажатию.
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(''))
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
