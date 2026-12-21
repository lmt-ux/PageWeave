(() => {
  const app = globalThis.PageWeave;
  const { clean, url, blocked } = app.dom;
  const ignored = ',head,object,embed,canvas,iframe,svg';
  const privateSelector = blocked + ignored;
  const protectedSelector = app.dom.protectedNodes + ignored;
  const structural = new Set(['href','src','aria-expanded','aria-selected','class','role','title','alt','id','aria-label',
    'aria-hidden','aria-checked','aria-pressed','aria-current','aria-disabled','aria-controls','aria-busy','aria-haspopup',
    'tabindex','dir','lang','width','height','target','rel','loading','colspan','rowspan','type']);
  const flags = new Set(['hidden','open','disabled','inert','multiple','required','readonly']);
  const shadow = node => node instanceof ShadowRoot;
  const isText = node => node?.nodeType === Node.TEXT_NODE;
  const kind = node => isText(node) ? '#text' : node.localName;
  const safeValue = (name, value) => {
    if (value == null) return null;
    return name === 'href' || name === 'src' ? url(value) : clean(value, 1400);
  };

  // MutationObserver runs after a batch. Walk it backwards so even a removed
  // sibling still has its old parent and ordinal when its location is read.
  function virtualTree(later) {
    const children = new Map();
    const parents = new Map();
    const indices = new Map();
    function list(parent) {
      if (!children.has(parent)) children.set(parent, Array.from(parent.childNodes));
      return children.get(parent);
    }
    function ordinal(parent, node) {
      if (!indices.has(parent)) {
        const counts = new Map(), positions = new Map();
        for (const child of list(parent)) {
          const name = kind(child);
          const n = (counts.get(name) || 0) + 1;
          counts.set(name, n);
          positions.set(child, n);
        }
        indices.set(parent, positions);
      }
      return indices.get(parent).get(node);
    }
    function undo(record) {
      const array = list(record.target);
      let start = record.previousSibling ? array.indexOf(record.previousSibling) + 1 : 0;
      if (record.addedNodes.length) {
        const found = array.indexOf(record.addedNodes[0]);
        if (found >= 0) start = found;
      } else if (record.nextSibling) {
        const found = array.indexOf(record.nextSibling);
        if (found >= 0) start = found;
      }
      if (record.removedNodes.length <= 4000) {
        array.splice(start,record.addedNodes.length,...record.removedNodes);
      } else {
        const restored = array.slice(0,start).concat(Array.from(record.removedNodes),array.slice(start+record.addedNodes.length));
        children.set(record.target,restored);
      }
      for (const node of record.addedNodes) parents.set(node, null);
      for (const node of record.removedNodes) parents.set(node, record.target);
      indices.delete(record.target);
    }
    function attr(node,name) {
      const values = later.get(node);
      return values?.has(name) ? values.get(name) : node.getAttribute(name);
    }
    const text = node => later.get(node)?.get('#text') ?? node.data;
    const hidden = node => attr(node,'hidden') != null || attr(node,'aria-hidden') === 'true' ||
      attr(node,'data-private') != null || /(?:^|\s)pw-private(?:\s|$)/.test(attr(node,'class') || '') ||
      (attr(node,'contenteditable') != null && attr(node,'contenteditable') !== 'false');
    function locate(node, visibilityChange) {
      const parts = [], xpath = [], hosts = [], hostXPaths = [];
      let current = node, textIndex = null;
      while (current && current !== document) {
        if (shadow(current)) {
          parts.unshift('>>>');
          xpath.unshift('>>>');
          current = current.host;
          continue;
        }
        if (current instanceof Element) {
          if (current === node && visibilityChange) {
            if (current.matches(protectedSelector)) return null;
          } else if (current.matches(privateSelector) || (later.has(current) && hidden(current))) return null;
        }
        const parent = parents.has(current) ? parents.get(current) : current.parentNode;
        if (!parent) return null;
        const index = ordinal(parent,current);
        if (!index) return null;
        if (isText(current)) {
          textIndex = index;
          xpath.unshift('text()[' + index + ']');
        } else if (current instanceof Element) {
          const tag = current.localName;
          parts.unshift(CSS.escape(tag) + ':nth-of-type(' + index + ')');
          xpath.unshift(tag + '[' + index + ']');
        } else return null;
        current = parent;
      }
      if (current !== document || !parts.length) return null;
      for (const part of parts.join(' > ').split(' > >>> > ')) hosts.push(part);
      for (const part of xpath.join('/').split('/>>>/')) hostXPaths.push('/' + part);
      const selector = hosts.pop();
      const localXPath = hostXPaths.pop();
      const path = [...hosts,selector].join(' >>> ') + (textIndex ? ' ::text(' + textIndex + ')' : '');
      return { path, selector, xpath: localXPath, hosts, hostXPaths, textIndex };
    }
    return { undo, locate, text, attr, hidden, children:node => children.get(node) || node.childNodes };
  }

  function describe(node,tree) {
    if (isText(node)) return { text: clean(tree.text(node),1400), truncated: tree.text(node).length > 1400 };
    const fragment = app.structure(node, 110, 3800, true, tree);
    return { tag: node.localName, html: fragment.html, truncated: fragment.truncated };
  }

  function createJournal() {
    let entries = [], skipped = 0, size = 0, sequence = 0, nextReplacement = 0;
    function collect(records, actionId) {
      if (!records.length) return;
      const later = new Map();
      const tree = virtualTree(later);
      const reversed = [];
      const at = Date.now(), pagePath = url(location.href);
      function emit(node, op, getData, visibilityChange = false) {
        if (!(node instanceof Element) && !isText(node)) return;
        if (size > 1800000 || entries.length + reversed.length >= 2000) { skipped++; return; }
        const position = tree.locate(node,visibilityChange);
        if (!position) return;
        const data = getData();
        if (data && data.before !== undefined && data.before === data.after) return;
        const entry = { at, op, pagePath, actionId, ...position, ...data };
        reversed.push(entry);
        size += JSON.stringify(entry).length;
      }
      for (let i = records.length - 1; i >= 0; --i) {
        const record = records[i];
        const node = record.target;
        if (record.type === 'childList') {
          const replacement = record.addedNodes.length && record.removedNodes.length ? ++nextReplacement : undefined;
          for (let j = record.addedNodes.length - 1; j >= 0; --j) {
            const n = record.addedNodes[j];
            emit(n,'add',() => ({ replacement, after: describe(n,tree) }));
          }
          tree.undo(record);
          for (let j = record.removedNodes.length - 1; j >= 0; --j) {
            const n = record.removedNodes[j];
            emit(n,'remove',() => ({ replacement, before: describe(n,tree) }));
          }
        } else {
          if (!(node instanceof Element) && !isText(node)) continue;
          const name = record.attributeName || '#text';
          if (!later.has(node)) later.set(node,new Map());
          const values = later.get(node);
          const next = values.has(name) ? values.get(name) :
            isText(node) ? node.data : node.getAttribute(name);
          if (record.oldValue !== next) {
            emit(node,'modify',() => {
              if (flags.has(name)) return { attribute:name, before:record.oldValue != null, after:next != null };
              if (name === '#text' || structural.has(name)) return {
                attribute:name, before:safeValue(name,record.oldValue), after:safeValue(name,next)
              };
              return { attribute:clean(name,120), valuesOmitted:true,
                kind:record.oldValue == null ? 'added' : next == null ? 'removed' : 'changed' };
            }, name === 'hidden' || name === 'aria-hidden');
          }
          values.set(name,record.oldValue);
        }
      }
      for (const change of reversed.reverse()) {
        change.seq = ++sequence;
        entries.push(change);
      }
    }
    function drain() {
      const batch = { changes:entries, skippedChanges:skipped };
      entries = [];
      size = skipped = 0;
      return batch;
    }
    return { collect, drain, needsFlush:() => size >= 700000 || entries.length >= 800, reset() { drain(); sequence = 0; } };
  }
  app.livePath = node => virtualTree(new Map()).locate(node);
  app.createJournal = createJournal;
})();