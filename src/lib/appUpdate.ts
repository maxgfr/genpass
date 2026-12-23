// A new version takes over the page's files, so the page has to reload; but a
// reload drops everything that is only in memory (an unlocked vault, a
// generated password, a half-filled form). An untouched page reloads at once,
// one in use waits for its user.

export const UPDATE_READY_EVENT = 'genpass:update-ready'

let used = false
if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, () => (used = true), { once: true, capture: true })
  }
}

export function onUpdateReady(reload: () => void = () => window.location.reload()): void {
  if (used) window.dispatchEvent(new Event(UPDATE_READY_EVENT))
  else reload()
}
