(() => {
  const app = globalThis.PageWeave ??= {};
  const { redact } = app.privacy;
  const protectedNodes = 'script,style,noscript,template,input,textarea,select,option,[contenteditable]:not([contenteditable=false]),[data-private],.pw-private';
  const blocked = protectedNodes + ',[hidden],[aria-hidden=true]';
  const clean = (value, limit = 220) => redact(String(value ?? '')).replace(/\s+/g, ' ').trim().slice(0, limit);
  function url(value) {
    if (!value) return '';
    try {
      const u = new URL(value, location.href);
      return /^https?:$/.test(u.protocol) ? redact(u.origin + u.pathname).slice(0, 1024) : '';
    } catch { return ''; }
  }
  function allowed(node) {
    if (!(node instanceof Element)) return false;
    for (let current = node; current;) {
      if (current.closest(blocked)) return false;
      const root = current.getRootNode();
      current = root instanceof ShadowRoot ? root.host : null;
    }
    return true;
  }
  function text(node, limit = 600) {
    if (!node || !allowed(node)) return '';
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let part, result = '', visited = 0;
    while ((part = walker.nextNode()) && result.length < limit && ++visited <= 500) {
      if (allowed(part.parentElement)) result += ' ' + clean(part.data, limit);
    }
    return clean(result, limit);
  }
  function classes(node) {
    return Array.from(node.classList).filter(c => c.length <= 60 && !/\d{5,}/.test(c)).slice(0, 4);
  }
  function step(node) {
    let index = 1;
    for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev.localName === node.localName) index++;
    }
    return CSS.escape(node.localName) + ':nth-of-type(' + index + ')';
  }
  function selector(node) {
    const segments = [];
    for (let current = node; current; current = current.parentElement) {
      if (current.id && current.id.length < 80 && !/\d{6,}/.test(current.id)) {
        segments.unshift('#' + CSS.escape(current.id));
        break;
      }
      if (current === document.body) {
        segments.unshift('body');
        break;
      }
      segments.unshift(step(current));
      if (segments.length >= 20) break;
    }
    return segments.join(' > ');
  }
  function xpath(node) {
    const parts = [];
    for (let current = node; current && parts.length < 30; current = current.parentElement) {
      let i = 1;
      for (let prev = current.previousElementSibling; prev; prev = prev.previousElementSibling) {
        if (prev.localName === current.localName) i++;
      }
      parts.unshift(current.localName + '[' + i + ']');
    }
    return '/' + parts.join('/');
  }
  function describe(node) {
    if (!(node instanceof Element)) return {};
    const item = { tag: node.localName, selector: selector(node), xpath: xpath(node) };
    if (allowed(node)) {
      item.label = clean(node.getAttribute('aria-label') || node.getAttribute('alt') || text(node, 80), 80);
      item.role = clean(node.getAttribute('role'), 40);
    }
    return item;
  }
  // Keep tracking/query updates in one document, but isolate SPA path navigation.
  const webpagePath=()=>location.origin+location.pathname+(/^#!?\//.test(location.hash)?location.hash.split('?')[0]:'');
  app.dom = { webpagePath, clean, url, text, classes, step, selector, xpath, describe, allowed, blocked, protectedNodes };
})();
