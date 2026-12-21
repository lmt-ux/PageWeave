(() => {
  const app = globalThis.PageWeave;
  const { url, clean, text, describe, allowed, classes } = app.dom;
  const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
  const tags = new Set(['br','hr','img','source','wbr','area','col','track']);
  // Inert reconstruction. Do not copy scripts, form values, event handlers or arbitrary data attributes.
  function structure(root = document.body, maxNodes = 8000, maxSize = 750000, isolate = false, view = null) {
    let size = 0, count = 0, shadowRoots = 0, truncated = false;
    const plain = [];
    const lines = [];
    function visit(node, depth) {
      if (count >= maxNodes || size >= maxSize || depth > 70) {
        truncated = true;
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        const value = clean(view ? view.text(node) : node.data, 3000);
        if (value) {
          lines.push(escape(value));
          size += value.length;
          plain.push(value);
          if (value.length === 3000) truncated = true;
        }
        return;
      }
      if (!(node instanceof Element) || node.matches(app.dom.blocked + ',svg,object,embed,canvas,link,meta')) return;
      if (view?.hidden(node)) return;
      const tag = node.localName;
      if (!/^[a-z][a-z0-9-]*$/.test(tag)) return;
      count++;
      let attrs = '';
      for (const name of ['id','class','role','title','alt','aria-label','href','src']) {
        let value = view ? view.attr(node,name) : node.getAttribute(name);
        if (!value) continue;
        if (name === 'src' || name === 'href') value = url(value);
        if (name === 'class') value = (view ? value.split(/\s+/).filter(c => c.length <= 60 && !/\d{5,}/.test(c)).slice(0,4) : classes(node)).join(' ');
        if (value) attrs += ' ' + name + '="' + escape(clean(value, 200)) + '"';
      }
      lines.push('<' + tag + attrs + '>');
      size += attrs.length + tag.length * 2 + 5;
      if (tags.has(tag)) return;
      for (const child of view ? view.children(node) : node.childNodes) {
        if (count >= maxNodes || size >= maxSize) { truncated = true; break; }
        visit(child, depth + 1);
      }
      if (node.shadowRoot && (!isolate || node === root)) {
        shadowRoots++;
        lines.push('<!-- open shadow root -->');
        for (const child of view ? view.children(node.shadowRoot) : node.shadowRoot.childNodes) visit(child, depth + 1);
      }
      lines.push('</' + tag + '>');
    }
    visit(root, 0);
    return { html: lines.join('\n'), text: plain.join('\n'), count, shadowRoots, truncated };
  }

  // Describe how to find a control, without reading its current value or selection.
  function controlIndex(limits) {
    const controls = [];
    const primary = document.querySelectorAll('button,input:not([type=hidden]),textarea,select,[role=button],[role=tab],[role=combobox]');
    const links = document.querySelectorAll('a:not([href]),a[href=""],a[href="#"]');
    const nodes = new Set([...primary, ...links]);
    for (const node of nodes) {
      if (node.closest('[hidden],[aria-hidden=true],[data-private],.pw-private,[contenteditable=true]') ||
          node.matches('input[type=password],input[type=file]')) continue;
      if (controls.length >= 250) {
        limits.push('控件索引最多 250 项');
        break;
      }
      const formInput = node.matches('input,textarea,select');
      const label = node.getAttribute('aria-label') || node.getAttribute('title') ||
        (formInput ? node.getAttribute('placeholder') : text(node, 100));
      controls.push({
        tag: node.localName, type: clean(node.getAttribute('type') || node.getAttribute('role'), 40),
        selector: app.dom.selector(node), label: clean(label, 100),
        disabled: node.matches(':disabled,[aria-disabled=true]'),
        visible: !!node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden'
      });
    }
    return controls;
  }

  function take(resources) {
    const dom = structure();
    const limits = [];
    const select = (query, cap, label, map) => {
      const nodes = document.querySelectorAll(query);
      if (nodes.length > cap) limits.push(label + '最多收录 ' + cap + ' 项');
      return Array.from(nodes).slice(0, cap).filter(allowed).map(map);
    };
    const links = select('a[href]', 1200, '链接', n =>
      ({ text: text(n, 140), path: url(n.href) })).filter(n => n.path);
    const images = select('img', 700, '图片', n => ({
      path: url(n.currentSrc || n.src), alt: clean(n.alt), width: n.naturalWidth, height: n.naturalHeight
    })).filter(i => i.path);
    const headings = select('h1,h2,h3,h4,h5,h6', 160, '标题', n => ({ tag: n.localName, text: text(n, 200) }));
    const landmarks = select('main,section,article,nav,table,[role],a[href],button,h1,h2,h3', 350, '定位元素', n => {
      const box = n.getBoundingClientRect();
      return { ...describe(n), rect: [box.x,box.y,box.width,box.height].map(Math.round) };
    });
    const frames = select('iframe', 100, '内嵌页面', n => ({ path: url(n.src), title: clean(n.title) }));
    const components = select('dialog,details,[role=dialog],[role=menu],[role=tablist],[role=tabpanel],[role=combobox],[role=listbox],[aria-expanded],[aria-controls],[popover]',
      150, '动态组件', node => ({
        kind: clean(node.getAttribute('role') || (node.hasAttribute('popover') ? 'popover' : node.localName), 48),
        selector: app.dom.selector(node), visible: !!node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden',
        expanded: node.getAttribute('aria-expanded'), controls: clean(node.getAttribute('aria-controls')),
        open: node.matches('details,dialog') ? node.open : null
      }));
    const openRoots = app.components.componentSnapshot(limits);
    const groups = app.lists.discover();
    const assets = resources.snapshot();
    if (assets.overflow) limits.push('资源时序最多保留 1800 条');
    if (assets.scriptCount > assets.scripts.length) limits.push('脚本清单最多 400 项');
    if (assets.styleCount > assets.styles.length) limits.push('样式清单最多 300 项');
    if (dom.truncated) limits.push('DOM 已达到快照大小或深度上限');
    if (groups.some(g => g.total > 200)) limits.push('每组列表快照最多 200 行');
    const current = new URL(location.href);
    const nav = performance.getEntriesByType('navigation')[0];
    return {
      schemaVersion: 5, title: clean(document.title, 200) || location.hostname, url: url(location.href),
      capturedAt: Date.now(), lang: clean(document.documentElement.lang, 32),
      queryKeys: [...new Set(current.searchParams.keys())].slice(0, 50).map(k => clean(k, 64)),
      description: clean(document.querySelector('meta[name=description]')?.content, 500),
      viewport: { width: innerWidth, height: innerHeight, scrollHeight: document.documentElement.scrollHeight },
      navigation: nav && { type: nav.type, domReadyMs: Math.round(nav.domContentLoadedEventEnd),
        loadMs: Math.round(nav.loadEventEnd) },
      headings, links, images, landmarks, frames, components, openRoots, dom, assets, groups, controls: controlIndex(limits), limits
    };
  }
  app.structure = structure;
  app.snapshot = take;
})();
