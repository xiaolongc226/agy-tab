/**
 * Content script injected into web pages for AgyTab.
 * Handles:
 *  - Live selection tracking (debounced notifications to background)
 *  - Clean readable page extraction & @eN interactive element reference tagging
 *  - Scoped click (with visual ripple), form typing (React/Vue compatible), scroll, and text highlights
 */
(() => {
  if (window.__AGYTAB_PAGE_BRIDGE_LOADED__) return;
  window.__AGYTAB_PAGE_BRIDGE_LOADED__ = true;

  const STYLE_ID = 'agytab-injected-styles';

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      mark.agytab-highlight {
        background: rgba(66, 133, 244, 0.24);
        border-bottom: 2px solid #4285f4;
        color: inherit;
        border-radius: 3px;
        padding: 0 2px;
        transition: background 0.2s ease;
      }
      mark.agytab-highlight:hover {
        background: rgba(66, 133, 244, 0.38);
      }
      .agytab-click-ripple {
        position: fixed;
        width: 28px;
        height: 28px;
        margin-left: -14px;
        margin-top: -14px;
        border-radius: 50%;
        border: 2.5px solid #4285f4;
        background: rgba(66, 133, 244, 0.18);
        pointer-events: none;
        z-index: 2147483647;
        animation: agytab-ripple 0.65s ease-out forwards;
      }
      @keyframes agytab-ripple {
        0% { transform: scale(0.4); opacity: 1; }
        100% { transform: scale(2.1); opacity: 0; }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function showClickRipple(el) {
    ensureStyles();
    const rect = el.getBoundingClientRect();
    const ripple = document.createElement('div');
    ripple.className = 'agytab-click-ripple';
    ripple.style.left = `${rect.left + rect.width / 2}px`;
    ripple.style.top = `${rect.top + rect.height / 2}px`;
    document.documentElement.appendChild(ripple);
    setTimeout(() => ripple.remove(), 700);
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function normalizeRef(ref) {
    if (!ref) return null;
    return String(ref).trim().replace(/^@/, '');
  }

  function findTargetElement(ref, selector) {
    const cleanRef = normalizeRef(ref);
    if (cleanRef) {
      const byRef = document.querySelector(`[data-agytab-ref="${CSS.escape(cleanRef)}"]`);
      if (byRef) return byRef;
    }
    if (selector) {
      try {
        const bySel = document.querySelector(selector);
        if (bySel) return bySel;
      } catch (err) {
        throw new Error(`Invalid CSS selector "${selector}": ${err.message}`);
      }
    }
    throw new Error(`Element not found (ref=${ref || 'none'}, selector=${selector || 'none'}). Call browser_read_page first to refresh refs.`);
  }

  function getAccessibleLabel(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria.trim();
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const labelEl = document.getElementById(labelledBy);
      if (labelEl?.innerText) return labelEl.innerText.trim();
    }
    if (el.id) {
      const forLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (forLabel?.innerText) return forLabel.innerText.trim();
    }
    if (el.placeholder) return el.placeholder.trim();
    if (el.title) return el.title.trim();
    if (el.alt) return el.alt.trim();
    const text = (el.innerText || el.value || '').replace(/\s+/g, ' ').trim();
    return text.slice(0, 80);
  }

  function extractInteractiveElements(limit = 120) {
    // Clear previous refs
    document.querySelectorAll('[data-agytab-ref]').forEach((n) => n.removeAttribute('data-agytab-ref'));

    const selector = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'textarea',
      'select',
      '[role="button"]',
      '[role="link"]',
      '[role="tab"]',
      '[role="textbox"]',
      '[contenteditable="true"]',
    ].join(',');

    const nodes = Array.from(document.querySelectorAll(selector));
    const items = [];
    let counter = 1;

    for (const el of nodes) {
      if (items.length >= limit) break;
      if (!isVisible(el)) continue;
      const ref = `e${counter++}`;
      el.setAttribute('data-agytab-ref', ref);

      const tag = el.tagName.toLowerCase();
      const item = {
        ref: `@${ref}`,
        tag,
        type: el.getAttribute('type') || el.getAttribute('role') || undefined,
        label: getAccessibleLabel(el),
      };
      if (tag === 'a' && el.href) item.href = el.href;
      if ((tag === 'input' || tag === 'textarea' || tag === 'select') && el.type !== 'password') {
        if (el.value) item.value = String(el.value).slice(0, 120);
      }
      if (el.disabled) item.disabled = true;
      items.push(item);
    }
    return items;
  }

  function extractCleanText(maxChars) {
    const root =
      document.querySelector('main') ||
      document.querySelector('article') ||
      document.querySelector('[role="main"]') ||
      document.body;
    if (!root) return '';
    const raw = (root.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    if (raw.length <= maxChars) return raw;
    return raw.slice(0, maxChars) + `\n\n[Truncated ${raw.length - maxChars} additional characters]`;
  }

  function extractHeadings() {
    return Array.from(document.querySelectorAll('h1, h2, h3'))
      .filter(isVisible)
      .slice(0, 40)
      .map((h) => ({
        level: h.tagName.toLowerCase(),
        text: (h.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      }))
      .filter((h) => h.text);
  }

  function readPage({ maxChars = 24000, includeInteractive = true } = {}) {
    const result = {
      url: location.href,
      title: document.title || '',
      lang: document.documentElement.lang || '',
      scrollY: Math.round(window.scrollY),
      scrollHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight,
      headings: extractHeadings(),
      text: extractCleanText(maxChars),
    };
    if (includeInteractive) {
      result.interactive = extractInteractiveElements(120);
    }
    return result;
  }

  function getSelectionSnapshot() {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    let context = '';
    if (text && sel.anchorNode) {
      const parentEl =
        sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
      const block = parentEl?.closest('p, li, pre, blockquote, td, section, article, div');
      context = (block?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    }
    return {
      url: location.href,
      title: document.title || '',
      text: text.slice(0, 8000),
      context,
    };
  }

  function performClick({ ref, selector }) {
    const el = findTargetElement(ref, selector);
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    showClickRipple(el);
    el.focus?.({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    el.click();
    return {
      clicked: true,
      tag: el.tagName.toLowerCase(),
      label: getAccessibleLabel(el),
      url: location.href,
    };
  }

  function setNativeValue(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
  }

  function performType({ ref, selector, text, clear = true, submit = false }) {
    const el = findTargetElement(ref, selector);
    el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    showClickRipple(el);
    el.focus();

    if (el.isContentEditable) {
      if (clear) el.textContent = '';
      el.textContent = clear ? text : (el.textContent || '') + text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    } else if (el instanceof HTMLSelectElement) {
      setNativeValue(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      const nextVal = clear ? text : (el.value || '') + text;
      setNativeValue(el, nextVal);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    if (submit) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      if (el.form && typeof el.form.requestSubmit === 'function') {
        try {
          el.form.requestSubmit();
        } catch {}
      }
    }

    return {
      typed: true,
      tag: el.tagName.toLowerCase(),
      label: getAccessibleLabel(el),
      submitted: submit,
    };
  }

  function performScroll({ direction = 'down', amount = 600, ref }) {
    if (ref) {
      const el = findTargetElement(ref, null);
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return { scrolledTo: ref, scrollY: Math.round(window.scrollY) };
    }
    if (direction === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (direction === 'bottom') {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
    } else if (direction === 'up') {
      window.scrollBy({ top: -Math.abs(amount), behavior: 'smooth' });
    } else {
      window.scrollBy({ top: Math.abs(amount), behavior: 'smooth' });
    }
    return {
      direction,
      scrollY: Math.round(window.scrollY),
      scrollHeight: document.documentElement.scrollHeight,
    };
  }

  function clearHighlights() {
    const marks = document.querySelectorAll('mark.agytab-highlight');
    marks.forEach((mark) => {
      const parent = mark.parentNode;
      if (!parent) return;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
    });
    return marks.length;
  }

  function performHighlight({ text, note = '', clear = false }) {
    ensureStyles();
    let cleared = 0;
    if (clear) cleared = clearHighlights();
    if (!text || !text.trim()) {
      return { cleared, highlighted: 0 };
    }

    const needle = text.trim();
    const needleLower = needle.toLowerCase();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const matches = [];

    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.parentElement) continue;
      const tag = node.parentElement.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'MARK') continue;
      if (!isVisible(node.parentElement)) continue;
      const idx = node.nodeValue.toLowerCase().indexOf(needleLower);
      if (idx !== -1) {
        matches.push({ node, idx });
        if (matches.length >= 5) break;
      }
    }

    let firstMark = null;
    for (const m of matches) {
      try {
        const range = document.createRange();
        range.setStart(m.node, m.idx);
        range.setEnd(m.node, m.idx + needle.length);
        const mark = document.createElement('mark');
        mark.className = 'agytab-highlight';
        if (note) mark.title = `AgyTab: ${note}`;
        range.surroundContents(mark);
        if (!firstMark) firstMark = mark;
      } catch {}
    }

    if (firstMark) {
      firstMark.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    return {
      cleared,
      highlighted: matches.length,
      found: matches.length > 0,
    };
  }

  // Listen for actions from background.js
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'agytab.ping') {
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === 'agytab.action') {
      try {
        let result;
        switch (msg.action) {
          case 'readPage':
            result = readPage(msg.payload);
            break;
          case 'getSelection':
            result = getSelectionSnapshot();
            break;
          case 'click':
            result = performClick(msg.payload);
            break;
          case 'type':
            result = performType(msg.payload);
            break;
          case 'scroll':
            result = performScroll(msg.payload);
            break;
          case 'highlight':
            result = performHighlight(msg.payload);
            break;
          default:
            throw new Error(`Unknown page action: ${msg.action}`);
        }
        sendResponse({ result });
      } catch (err) {
        sendResponse({ error: err.message || String(err) });
      }
      return false;
    }
    return false;
  });

  // Live selection change emitter (debounced)
  let selTimer = null;
  let lastSelectionText = '';
  document.addEventListener('selectionchange', () => {
    clearTimeout(selTimer);
    selTimer = setTimeout(() => {
      const text = (window.getSelection()?.toString() || '').trim().slice(0, 8000);
      if (text === lastSelectionText) return;
      lastSelectionText = text;
      try {
        chrome.runtime.sendMessage({
          type: 'agytab.selectionChanged',
          text,
          url: location.href,
          title: document.title || '',
        });
      } catch {}
    }, 180);
  });
})();
