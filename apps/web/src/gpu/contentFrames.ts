/** Owns the contents of a leaf readout. Reusing the text node keeps every
 * timestamp change out of subtree childList observers on the workspace. */
export function updateReadout(el: Element, value: string) {
  const node = el.firstChild;
  if (node?.nodeType === 3 && !node.nextSibling) {
    if (node.nodeValue !== value) node.nodeValue = value;
  } else if (node || value) el.textContent = value;
}

/** A redraw of the same input (e.g. orbiting a paused scene) is not new data. */
export function contentCounter(data: DOMStringMap) {
  let last: string | undefined;
  let count = 0, previous: number | undefined, longest = 0;
  data.mediaContentFrames = "0";
  delete data.mediaGapMs;
  delete data.mediaMaxGapMs;
  return (key: string | undefined, now = performance.now()) => {
    if (!key || key === last) return;
    last = key;
    data.mediaContentFrames = String(++count);
    if (previous !== undefined) {
      const gap = now - previous;
      data.mediaGapMs = gap.toFixed(2);
      if (gap > longest) data.mediaMaxGapMs = (longest = gap).toFixed(2);
    }
    previous = now;
  };
}

const counters = new WeakMap<HTMLElement,ReturnType<typeof contentCounter>>();
export function noteMediaContent(el: HTMLElement) {
  let update = counters.get(el);
  if (!update) counters.set(el, update = contentCounter(el.dataset));
  update(el.dataset.ptsNs ?? el.dataset.logNs ?? el.dataset.ptsUs);
}
