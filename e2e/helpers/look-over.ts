/**
 * What a reader can see is wrong with a page that has something on it, found
 * by looking at the page itself: `await page.evaluate(lookOver)`. It runs in
 * the browser, so it uses nothing from outside itself.
 */
export function lookOver(): string[] {
  const found = new Set<string>();
  const words = (text: string | null): string => (text ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
  const name = (e: Element): string => `${e.tagName.toLowerCase()} "${words((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('data-testid'))}"`;
  const shown = (e: Element): boolean => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().width > 1;
  const above = (e: Element, test: (style: CSSStyleDeclaration) => boolean): boolean => {
    for (let at: Element | null = e; at; at = at.parentElement) if (test(getComputedStyle(at))) return true;
    return false;
  };
  /** The part of a box that nothing around it cuts off. */
  const uncut = (box: DOMRect, holder: Element): DOMRect => {
    let { left, right, top, bottom } = box;
    for (let at: Element | null = holder; at; at = at.parentElement) {
      if (getComputedStyle(at).overflow === 'visible') continue;
      const edge = at.getBoundingClientRect();
      [left, right, top, bottom] = [Math.max(left, edge.left), Math.min(right, edge.right), Math.max(top, edge.top), Math.min(bottom, edge.bottom)];
    }
    return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
  };

  // Words: no codes, no computer's dates. What is meant to be a code stands in one of these.
  const CODE = 'code, pre, kbd, samp, textarea, script, style, [contenteditable], .cm-editor';
  const boxes: { box: DOMRect; node: Node }[] = [];
  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const holder = node.parentElement;
    const text = words(node.nodeValue);
    if (!text || !holder || !shown(holder)) continue;
    if (!holder.closest(CODE)) {
      for (const [what, code] of [
        ['an id', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/], ['a code name', /(?<![\w./@-])[a-z]+(?:_[a-z0-9]+)+(?![\w./@-])/],
        ["a computer's date", /\b\d{4}-\d\d-\d\d(?:T\d\d:\d\d|\b)/], ['a value nobody wrote', /\[object |\bundefined\b|\bNaN\b|\bnull\b/],
      ] as const) if (code.test(node.nodeValue ?? '')) found.add(`${what}: "${text}"`);
    }
    // What stays in place while the page scrolls may stand over it.
    if (above(holder, style => style.position === 'fixed' || style.position === 'sticky')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const box of [...range.getClientRects()].map(one => uncut(one, holder))) if (box.width > 2 && box.height > 2) boxes.push({ box, node });
  }

  // Two texts in one place.
  const over = (a: DOMRect, b: DOMRect): boolean => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 5;
  boxes.sort((a, b) => a.box.top - b.box.top);
  boxes.forEach((one, at) => {
    for (let next = at + 1; next < boxes.length && boxes[next].box.top < one.box.bottom; next++) {
      const other = boxes[next];
      if (one.node !== other.node && over(one.box, other.box)) found.add(`one text over another: "${words(one.node.nodeValue)}" and "${words(other.node.nodeValue)}"`);
    }
  });

  // What a reader presses: on the screen, whole, and under nothing else. The screen is as wide as the page is meant to be,
  // not `innerWidth`: a phone zooms out until everything fits, and then nothing is off the screen.
  const wide = document.documentElement.clientWidth;
  const PRESSED = 'button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="tab"], [role="menuitem"]';
  for (const e of document.querySelectorAll(PRESSED)) {
    if (!shown(e) || above(e, style => /auto|scroll/.test(style.overflowX))) continue;
    const box = e.getBoundingClientRect();
    if (box.left < -1 || box.right > wide + 1) found.add(`off the screen: ${name(e)}`);
  }
  for (const e of document.querySelectorAll<HTMLElement>(`button, .btn, summary, label, legend, h1, h2, h3, th, dt, [role="tab"], base-status`)) {
    if (!shown(e) || e.title || e.closest('[title]')) continue;
    if (/hidden|clip/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1) found.add(`cut: ${name(e)}`);
  }
  const scrolled = [...document.querySelectorAll('*')].filter(e => e.scrollTop > 0).map(e => [e, e.scrollTop] as const);
  for (const e of document.querySelectorAll(PRESSED)) {
    if (!shown(e) || (e as HTMLButtonElement).disabled || above(e, style => style.pointerEvents === 'none')) continue;
    e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const box = e.getBoundingClientRect();
    const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
    const top = document.elementFromPoint(x, y);
    // A field's own label or picture may lie on it.
    if (top && !e.contains(top) && !top.contains(e) && !(e.id && top.closest(`label[for="${CSS.escape(e.id)}"]`))) found.add(`covered: ${name(e)} by ${name(top)}`);
  }
  for (const e of document.querySelectorAll('*')) if (e.scrollTop > 0) e.scrollTop = 0;
  for (const [e, top] of scrolled) e.scrollTop = top;

  // In the app the page scrolls inside its frame.
  if ([document.documentElement, ...document.querySelectorAll('.xrm-main')].some(e => e.scrollWidth > e.clientWidth + 1)) found.add('the page scrolls sideways');
  return [...found];
}
