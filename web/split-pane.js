export function bindSplitPane({ handle, container, property, storageKey, direction, bounds }) {
  let preferredWidth, width = 0, drag;
  try {
    const stored = Number(window.localStorage.getItem(storageKey));
    if (Number.isInteger(stored) && stored > 0 && stored <= 1200) preferredWidth = stored;
  } catch { /* Browser storage is optional. */ }

  function applyWidth(value, range = bounds()) {
    const { min, max, initial } = range;
    width = Math.round(Math.min(max, Math.max(min, value ?? initial)));
    container.style.setProperty(property, `${width}px`);
    handle.setAttribute("aria-valuemin", String(min));
    handle.setAttribute("aria-valuemax", String(max));
    handle.setAttribute("aria-valuenow", String(width));
    handle.setAttribute("aria-valuetext", `${width} 像素`);
  }

  function rememberWidth() {
    preferredWidth = width;
    try { window.localStorage.setItem(storageKey, String(width)); } catch { /* Keep the preference for this page. */ }
  }

  function finishDrag(commit) {
    if (!drag) return;
    const previous = drag;
    drag = null;
    container.classList.remove("column-resizing");
    if (commit) rememberWidth();
    else applyWidth(previous.width);
    if (handle.hasPointerCapture(previous.id)) handle.releasePointerCapture(previous.id);
  }

  function refresh() {
    if (drag || !handle.getClientRects().length) return;
    applyWidth(preferredWidth);
  }

  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary || drag || !handle.getClientRects().length) return;
    handle.focus({ preventScroll: true });
    event.preventDefault();
    drag = { id: event.pointerId, start: event.clientX, width };
    container.classList.add("column-resizing");
    try { handle.setPointerCapture(event.pointerId); } catch { finishDrag(false); }
  });
  handle.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    applyWidth(drag.width + direction * (event.clientX - drag.start));
  });
  handle.addEventListener("pointerup", event => { if (drag?.id === event.pointerId) finishDrag(true); });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    handle.addEventListener(type, event => { if (drag?.id === event.pointerId) finishDrag(false); });
  }
  handle.addEventListener("keydown", event => {
    if (event.key === "Escape" && drag) {
      event.preventDefault();
      finishDrag(false);
      return;
    }
    if (drag) return;
    const range = bounds();
    const step = (event.shiftKey ? 64 : 16) * direction;
    let next;
    switch (event.key) {
      case "ArrowLeft": next = width - step; break;
      case "ArrowRight": next = width + step; break;
      case "Home": next = range.min; break;
      case "End": next = range.max; break;
      default: return;
    }
    event.preventDefault();
    applyWidth(next, range);
    rememberWidth();
  });
  window.addEventListener("blur", () => finishDrag(false));
  window.addEventListener("resize", refresh);
  if (typeof window.ResizeObserver === "function") new window.ResizeObserver(refresh).observe(container);
  refresh();
  return refresh;
}
