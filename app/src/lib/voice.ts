// Бесплатный голос телефона (Web Speech API). Не поддерживается — остаётся текст.
export function speak(text: string) {
  if (!('speechSynthesis' in window)) return
  try {
    const u = new SpeechSynthesisUtterance(text)
    u.lang = 'ru-RU'
    const ru = speechSynthesis.getVoices().find((v) => v.lang?.startsWith('ru'))
    if (ru) u.voice = ru
    speechSynthesis.cancel()
    speechSynthesis.speak(u)
  } catch {
    /* голос не поддерживается — остаётся текст */
  }
}
