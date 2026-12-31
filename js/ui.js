/* Lyria 4 Playground — small DOM toolkit.
 * Classic script. Exposes window.L4.ui.
 *
 * Everything is built with createElement and textContent. Nothing in the app assigns HTML strings, so text from
 * the model, from files and from the user can never be parsed as markup.
 */
(function () {
  const L4 = (window.L4 = window.L4 || {});

  /**
   * h('button', { class: 'btn', onclick: fn, 'aria-label': 'Play', style: { '--i': 3 } }, child, 'text')
   * Attribute values of null, undefined or false are skipped.
   */
  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        const value = attrs[key];
        if (value === null || value === undefined || value === false) continue;
        if (key === 'class') el.className = value;
        else if (key === 'text') el.textContent = value;
        else if (key === 'style') { for (const p of Object.keys(value)) el.style.setProperty(p, String(value[p])); }
        else if (key === 'dataset') { for (const d of Object.keys(value)) el.dataset[d] = value[d]; }
        else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
        else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden') el[key] = value;
        else el.setAttribute(key, value === true ? '' : String(value));
      }
    }
    for (let i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function append(el, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) { child.forEach((c) => append(el, c)); return; }
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  function icon(name, cls) {
    return h('span', { class: 'icon' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true', text: name });
  }

  function clear(el) { el.replaceChildren(); return el; }

  // ------------------------------------------------------------------ floating layer (menus and popovers)
  let openLayer = null;

  function closeLayer() {
    if (!openLayer) return;
    const layer = openLayer;
    openLayer = null;
    document.removeEventListener('pointerdown', layer.onDown, true);
    document.removeEventListener('keydown', layer.onKey, true);
    window.removeEventListener('resize', closeLayer);
    layer.el.remove();
    if (layer.anchor) layer.anchor.setAttribute('aria-expanded', 'false');
    if (layer.restoreFocus && layer.anchor && document.contains(layer.anchor)) layer.anchor.focus();
  }

  function place(el, anchor, prefer) {
    const a = anchor.getBoundingClientRect();
    const gap = 6;
    const w = el.offsetWidth;
    const ht = el.offsetHeight;
    const below = a.bottom + gap + ht <= window.innerHeight - 8;
    const above = a.top - gap - ht >= 8;
    const top = (prefer === 'above' && above) || !below ? Math.max(8, a.top - gap - ht) : a.bottom + gap;
    let left = prefer === 'end' ? a.right - w : a.left;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    el.style.setProperty('top', top + 'px');
    el.style.setProperty('left', left + 'px');
  }

  /** Opens `content` in a floating panel next to `anchor`. Click the anchor again, click away or press Escape to close. */
  function openPopover(anchor, content, opts) {
    const o = opts || {};
    if (openLayer && openLayer.anchor === anchor) { closeLayer(); return null; }
    closeLayer();
    const el = h('div', { class: 'menu' + (o.class ? ' ' + o.class : ''), role: o.role || 'dialog' }, content);
    document.body.appendChild(el);
    place(el, anchor, o.prefer);
    const layer = {
      el, anchor, restoreFocus: false,
      onDown: (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) closeLayer(); },
      onKey: (e) => { if (e.key === 'Escape') { e.stopPropagation(); layer.restoreFocus = true; closeLayer(); } },
    };
    openLayer = layer;
    anchor.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', layer.onDown, true);
    document.addEventListener('keydown', layer.onKey, true);
    window.addEventListener('resize', closeLayer);
    return el;
  }

  /** items: [{ label, sub, icon, onSelect }], opts: { prefer, footer, class } */
  function openMenu(anchor, items, opts) {
    const o = opts || {};
    const list = items.map((item) => h('button', {
      class: 'menu-item', role: 'menuitem', type: 'button',
      onclick: () => { closeLayer(); item.onSelect(); },
    }, item.icon ? icon(item.icon) : null, h('span', null, item.label, item.sub ? h('span', { class: 'sub', text: item.sub }) : null)));
    const content = o.footer ? list.concat([o.footer]) : list;
    const el = openPopover(anchor, content, Object.assign({ role: 'menu' }, o));
    if (el) {
      el.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const i = list.indexOf(document.activeElement);
        list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length].focus();
      });
      list[0].focus({ preventScroll: true });
    }
    return el;
  }

  /**
   * Opens a custom listbox dropdown styled like AI Studio's mat-select panel.
   * options: [{ id, label }], selectedId: string, onSelect(id)
   */
  function openSelect(anchor, options, selectedId, onSelect) {
    const list = options.map((opt) => {
      const selected = opt.id === selectedId;
      return h('button', {
        class: 'select-option' + (selected ? ' selected' : ''),
        role: 'option',
        type: 'button',
        'aria-selected': String(selected),
        onclick: () => {
          if (openLayer) openLayer.restoreFocus = true;
          closeLayer();
          if (opt.id !== selectedId) onSelect(opt.id);
        },
      }, h('span', { class: 'select-option-label', text: opt.label }), selected ? icon('check', 'xs select-check') : null);
    });
    const el = openPopover(anchor, list, { role: 'listbox', class: 'select-panel', prefer: 'end' });
    if (el) {
      const minW = Math.max(anchor.getBoundingClientRect().width, 156);
      el.style.setProperty('min-width', Math.round(minW) + 'px');
      place(el, anchor, 'end');
      let typeBuf = '';
      let typeTimer = 0;
      el.addEventListener('keydown', (e) => {
        const i = list.indexOf(document.activeElement);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length].focus();
        } else if (e.key === 'Home') {
          e.preventDefault();
          list[0].focus();
        } else if (e.key === 'End') {
          e.preventDefault();
          list[list.length - 1].focus();
        } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          clearTimeout(typeTimer);
          typeBuf += e.key.toLowerCase();
          typeTimer = setTimeout(() => { typeBuf = ''; }, 500);
          const match = options.findIndex((o) => o.label.toLowerCase().startsWith(typeBuf));
          if (match >= 0) list[match].focus();
        }
      });
      const currentIdx = Math.max(0, options.findIndex((o) => o.id === selectedId));
      list[currentIdx].scrollIntoView({ block: 'nearest' });
      list[currentIdx].focus({ preventScroll: true });
    }
    return el;
  }

  // ------------------------------------------------------------------ dialogs
  /**
   * openDialog({ title, wide, body: Node | Node[], foot: Node[], extra: Node (between head and body), onClose })
   * Resolves nothing; returns { close, el }. Escape, the close button and a click on the backdrop all close it.
   */
  function openDialog(o) {
    closeLayer();
    const previous = document.activeElement;
    const titleId = 'dlg-' + Math.random().toString(36).slice(2, 8);
    let closed = false;
    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      layer.remove();
      if (o.onClose) o.onClose();
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
      if (e.key !== 'Tab') return;
      const focusable = Array.from(dialog.querySelectorAll('button, [href], input, select, textarea')).filter((n) => !n.disabled && n.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    const dialog = h('div', { class: 'dialog' + (o.wide ? ' wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
      h('div', { class: 'dialog-head' },
        h('h2', { id: titleId, text: o.title }),
        h('button', { class: 'btn-icon', type: 'button', 'aria-label': 'Schließen', onclick: close }, icon('close'))),
      o.extra || null,
      h('div', { class: 'dialog-body' }, o.body),
      o.foot && o.foot.length ? h('div', { class: 'dialog-foot' }, o.foot) : null);
    const layer = h('div', { class: 'dialog-layer', onpointerdown: (e) => { if (e.target === layer) close(); } }, dialog);
    document.body.appendChild(layer);
    document.addEventListener('keydown', onKey, true);
    const auto = dialog.querySelector('[data-autofocus]') || dialog.querySelector('input, textarea, select') || dialog.querySelector('.dialog-foot button');
    if (auto) auto.focus({ preventScroll: true });
    return { close, el: dialog };
  }

  // ------------------------------------------------------------------ toasts
  function toast(message, ms) {
    const host = document.getElementById('toasts');
    if (!host) return;
    const el = h('div', { class: 'toast', role: 'status', text: message });
    host.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 220); }, ms || 3200);
  }

  /** Copies text. Falls back to a hidden textarea where the async clipboard API is blocked. */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = h('textarea', { class: 'sr-only', readonly: true, 'aria-hidden': 'true' });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  L4.ui = { h, icon, clear, openPopover, openMenu, openSelect, closeLayer, openDialog, toast, copyText };
})();
