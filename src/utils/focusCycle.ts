type TabKeyEvent = { shiftKey: boolean; preventDefault: () => void };

/** Keeps Tab inside a dialog: moves focus to the next element, or the previous one with Shift, wrapping at the ends. */
export function cycleFocus(event: TabKeyEvent, focusable: HTMLElement[]) {
  if (focusable.length === 0) return;
  const currentIndex = focusable.indexOf(document.activeElement as HTMLElement);
  event.preventDefault();
  const nextIndex = event.shiftKey
    ? (currentIndex - 1 + focusable.length) % focusable.length
    : (currentIndex + 1) % focusable.length;
  focusable[nextIndex]?.focus();
}
