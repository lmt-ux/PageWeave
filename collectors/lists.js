(() => {
  const app = globalThis.PageWeave;
  const { text, clean, url, allowed, selector, step, classes } = app.dom;

  function fieldValue(row, field) {
    const node = field.path ? row.querySelector(field.path) : row;
    if (!node || !allowed(node)) return '';
    if (field.kind === 'link') return url(node.href);
    if (field.kind === 'image') return url(node.currentSrc || node.src);
    return text(node, 800);
  }

  function elementRow(element, rule) {
    return Object.fromEntries(rule.fields.map(field => [field.name, fieldValue(element, field)]));
  }

  function extract(rule, limit = 500, root = document) {
    const elements = [...root.querySelectorAll(rule.selector)].filter(allowed);
    const rows = [];
    const seen = new Set();
    let empty = 0, duplicates = 0, invalid = 0;
    for (const element of elements.slice(0, limit)) {
      const row = elementRow(element, rule);
      if (!Object.values(row).some(Boolean)) { empty++; continue; }
      const key = app.quality.identity(rule, row);
      if (seen.has(key)) { duplicates++; continue; }
      if (rule.key && !row[rule.key]) invalid++;
      seen.add(key);
      rows.push(row);
    }
    return { rule, total: elements.length, rows,
      quality: app.quality.report(rule.fields, rows, duplicates, empty, invalid) };
  }

  function fieldsFor(row) {
    if (row.localName === 'tr') {
      const titles = row.closest('table')?.querySelectorAll('thead th') || [];
      const taken = new Set();
      return [...row.children].slice(0, 16).map((cell, index) => {
        let name = text(titles[index], 32) || '列 ' + (index + 1);
        while (taken.has(name)) name += '·' + (index + 1);
        taken.add(name);
        return { name, kind: 'text', path: ':scope > :nth-child(' + (index + 1) + ')' };
      });
    }
    const fields = [{ name: '内容', kind: 'text', path: '' }];
    for (const [name, kind, query] of [
      ['标题', 'text', row.querySelector('h1,h2,h3,h4') ? 'h1,h2,h3,h4' :
        '[itemprop=name],[class*=title i]'],
      ['价格', 'text', '[itemprop=price],[class*=price i]'],
      ['链接', 'link', 'a[href]'],
      ['图片', 'image', 'img']
    ]) {
      if (row.matches(query) || row.querySelector(query)) {
        fields.push({ name, kind, path: row.matches(query) ? '' : query });
      }
    }
    // Repeated leaf nodes often contain useful fields without semantic markup.
    const nodes = row.querySelectorAll('span,p,small,time,strong,dd');
    for (const node of [...nodes].slice(0, 30)) {
      if (fields.length >= 8) break;
      if (node.children.length || !text(node, 60) || !allowed(node)) continue;
      if (fields.some(f => f.path && row.querySelector(f.path) === node)) continue;
      const parts = [];
      for (let cur = node; cur !== row; cur = cur.parentElement) parts.unshift(step(cur));
      fields.push({ name: '字段 ' + fields.length, kind: 'text', path: ':scope > ' + parts.join(' > ') });
    }
    return fields;
  }

  function discover() {
    const candidates = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let parent = document.body, count = 0;
    while (parent && count++ < 6000) {
      if (parent.childElementCount >= 2 && allowed(parent) &&
          !parent.closest('header,nav,footer,svg,form,thead')) {
        const groups = new Map();
        for (let child = parent.firstElementChild, n = 0; child && n < 500; child = child.nextElementSibling, n++) {
          if (!allowed(child) || !child.matches('li,tr,article,div,section,figure,a,dl,[role=listitem]')) continue;
          const tag = CSS.escape(child.localName);
          const className = classes(child)[0];
          for (const key of [tag, ...(className ? [tag + '.' + CSS.escape(className)] : [])]) {
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(child);
          }
        }
        let best;
        for (const [key, nodes] of groups) {
          if (nodes.length < 2) continue;
          const first = nodes[0];
          const semantic = first.matches('tr,li,article,[role=listitem]');
          const sample = nodes.slice(0, 3).map(n => text(n, 140));
          if (!sample.some(Boolean) || new Set(sample).size < 2) continue;
          const score = Math.min(30, nodes.length) + (semantic ? 15 : 0) +
            (first.querySelector('a,img') ? 6 : 0) + (key.includes('.') ? 4 : 0) +
            Math.min(sample[0].length / 10, 10);
          if (!best || score > best.score) best = { parent, first, key, score };
        }
        if (best) candidates.push(best);
      }
      parent = walker.nextNode();
    }
    return candidates.sort((a, b) => b.score - a.score).slice(0, 5).map(({ parent, first, key }) => {
      const label = first.matches('tr') ? '表格' : first.matches('li') ? '列表' : '卡片';
      const rule = {
        category: label,
        name: label + ' · ' + clean(key, 42),
        selector: selector(parent) + ' > ' + key,
        fields: fieldsFor(first)
      };
      return extract(rule, 200);
    }).filter(group => group.rows.length >= 2);
  }
  app.lists = { discover, extract, elementRow };
})();