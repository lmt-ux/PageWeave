(() => {
  const app = globalThis.PageWeave;
  const { allowed, selector, blocked, clean } = app.dom;

  function locator(node) {
    const hosts = [];
    for (let parent = node.getRootNode().host; parent; parent = parent.getRootNode().host) {
      hosts.unshift(selector(parent));
    }
    return { hosts, selector: selector(node) };
  }

  // Traverse only public component trees. Prune private subtrees before descent.
  function roots() {
    const found = [];
    const remaining = [document];
    let visited = 0;
    while (remaining.length) {
      const root = remaining.pop();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
        acceptNode: node => node.matches(blocked + ',svg,head,iframe,object,embed') ?
          NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
      });
      let node;
      while ((node = walker.nextNode())) {
        if (++visited > 24000 || found.length >= 500) return { found, limited: true };
        if (node.shadowRoot) {
          found.push(node.shadowRoot);
          remaining.push(node.shadowRoot);
        }
      }
    }
    return { found, limited:false };
  }

  function componentSnapshot(limits) {
    const { found, limited } = roots();
    if (limited) limits.push('开放组件遍历达到 24,000 个节点或 500 个根');
    const entries = [];
    let size = 0;
    for (const root of found) {
      if (size > 550000) {
        limits.push('开放组件内容达到 55 万字符');
        break;
      }
      const scope = app.structure(root.host, 180, 4800, true);
      size += scope.html.length;
      entries.push({ ...locator(root.host), tag:root.host.localName, html:scope.html, truncated:scope.truncated });
    }
    if (entries.some(item => item.truncated)) limits.push('部分开放组件结构为节选');
    return entries;
  }

  function createBuffer() {
    const cache = new Map();
    let size = 0;
    let limited = false;
    function capture(node, type) {
      if (limited || !(node instanceof Element) || !node.isConnected || !allowed(node)) return;
      const sample = app.dom.text(node, 560);
      if (!sample) return;
      const signature = node.localName + '|' + sample;
      if (cache.has(signature)) return;
      const fragment = app.structure(node, 60, 1800, true);
      if (size + fragment.html.length > 500000 || cache.size >= 500) {
        limited = true;
        return;
      }
      size += fragment.html.length;
      cache.set(signature, {
        at: Date.now(), type, ...locator(node), tag: clean(node.localName, 70),
        text: sample, html: fragment.html, truncated: fragment.truncated
      });
    }
    function collect(batches) {
      let budget = 24;
      for (const batch of batches) {
        if (batch.type === 'attributes') continue;
        const nodes = batch.type === 'characterData' ? [batch.target.parentElement] : batch.addedNodes;
        for (const node of nodes) {
          if (budget-- <= 0) return;
          capture(node?.nodeType === Node.TEXT_NODE ? node.parentElement : node, batch.type);
        }
      }
    }
    return {
      collect,
      snapshot(limits) {
        if (limited) limits.push('动态片段累计达到 500 项或 50 万字符上限');
        return [...cache.values()];
      },
      reset() { cache.clear(); size = 0; limited = false; }
    };
  }

  app.components = { roots, locator, componentSnapshot, createBuffer };
})();