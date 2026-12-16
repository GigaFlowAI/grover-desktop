// which of a shown page's input events are the person
// acting. Here, beside the pane that hears them; the device's activity rule reads it too.

/** Chromium's input event types that are the person acting: a press, a key, a scroll or a touch. */
const PERSON_INPUT = new Set([
  'mouseDown',
  'rawKeyDown',
  'keyDown',
  'char',
  'mouseWheel',
  'gestureScrollBegin',
  'gestureScrollUpdate',
  'touchStart',
])

/** A pointer that only moves, enters or leaves is not input (the person is not acting yet). */
export function isPersonInput(type: string): boolean {
  return PERSON_INPUT.has(type)
}
