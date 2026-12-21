// A lossless edit replaces one span; unchanged prefixes and suffixes cost no space.
export function patchFor(previous, next) {
  let start = 0, tail = 0;
  const common = Math.min(previous.length,next.length);
  while (start < common && previous[start] === next[start]) start++;
  while (tail < common - start && previous.at(-1-tail) === next.at(-1-tail)) tail++;
  return { start, remove: previous.length - start - tail, insert: next.slice(start,next.length-tail) };
}

export function applyPatch(text, patch) {
  return text.slice(0, patch.start) + patch.insert + text.slice(patch.start + patch.remove);
}

function fingerprint(row) {
  const canonical = Object.keys(row).sort().map(key => [
    key, String(row[key] ?? '').normalize('NFC').replace(/\s+/gu,' ').trim()
  ]);
  return JSON.stringify(canonical);
}

function records(page) {
  const rows = [];
  for (const group of page.groups || []) {
    for (const row of group.rows) {
      rows.push({ selector: group.rule.selector, category: group.rule.category, row });
    }
  }
  return rows;
}

// Use a host chain plus its occurrence for pages that repeat element IDs.
function rootEntries(page) {
  const result = new Map(), counts = new Map();
  for (const root of page?.openRoots || []) {
    const key = JSON.stringify([root.hosts,root.selector]);
    const occurrence = (counts.get(key) || 0) + 1;
    counts.set(key,occurrence);
    result.set(key + '/' + occurrence, { ...root, occurrence });
  }
  return result;
}
function rootDelta(page, previous) {
  const old = rootEntries(previous);
  const changes = [];
  for (const [key,root] of rootEntries(page)) {
    const prior = old.get(key);
    if (!prior || prior.html !== root.html || prior.truncated !== root.truncated) {
      changes.push({ op:prior ? 'modify' : 'add', ...root });
    }
    old.delete(key);
  }
  for (const { hosts,selector,occurrence } of old.values()) changes.push({ op:'remove',hosts,selector,occurrence });
  return changes;
}

export function revisionFor(page, previous, seq) {
  const prior = previous?.dom.html || '';
  const html = page.dom.html;
  const rows = records(page);
  const sameRows = !!previous && JSON.stringify(rows) === JSON.stringify(records(previous));
  return {
    type:'revision', at:page.capturedAt, seq, nodes:page.dom.count,
    patch:patchFor(prior,html), rows:sameRows ? null : rows, roots:rootDelta(page,previous),
    truncated:page.dom.truncated, previousAt:previous?.capturedAt || null
  };
}

// Group by normalized row values across snapshots and repeated containers.
// Keep observed spellings and all locations for inspection.
export class RecordIndex {
  #entries = new Map();
  observations = 0;
  observe(item, at) {
    const key = fingerprint(item.row);
    let entry = this.#entries.get(key);
    if (!entry) {
      entry = { firstSeen:at, lastSeen:at, observations:0, selectors:new Set(),
        category:item.category, row:item.row, variants:new Map() };
      this.#entries.set(key, entry);
    }
    entry.firstSeen = Math.min(entry.firstSeen,at);
    entry.lastSeen = Math.max(entry.lastSeen,at);
    entry.observations++;
    this.observations++;
    entry.selectors.add(item.selector);
    entry.variants.set(JSON.stringify(item.row),item.row);
    return this.observations;
  }
  values() {
    return Array.from(this.#entries.values(), ({ selectors,variants, ...entry }) => ({
      ...entry, selectors:[...selectors], variants:[...variants.values()].slice(1)
    }));
  }
}

export function diffSummary(revision, previous, changes) {
  const { start, remove, insert } = revision.patch;
  const removed = previous.slice(start, start+remove);
  return {
    at: revision.at, previousAt: revision.previousAt, nodes: revision.nodes,
    startLine: previous.slice(0,start).split('\n').length,
    removedCharacters: remove, insertedCharacters: insert.length,
    before: removed.slice(0,300), after: insert.slice(0,300),
    fromChange: changes[0]?.seq ?? null, throughChange: changes.at(-1)?.seq ?? null,
    changes: changes.length, paths: [...new Set(changes.map(c => c.path))].slice(0,12)
  };
}
// The sanitized structure serializer writes one text node per line. Keep an
// index even when no list rule was inferred. A location is evidence, not an ID.
export class TextIndex {
  #entries = new Map();
  observe(html, version) {
    const lines = html.split('\n');
    for (let i=0; i<lines.length; i++) {
      const line = lines[i];
      if (!line || line[0] === '<') continue;
      const value = line.replaceAll('&quot;','"').replaceAll('&gt;','>').replaceAll('&lt;','<').replaceAll('&amp;','&');
      const key = value.normalize('NFC').replace(/\s+/gu,' ').trim();
      if (!key) continue;
      let entry = this.#entries.get(key);
      if (!entry) {
        entry = { text:value, observations:0, locations:[] };
        this.#entries.set(key,entry);
      }
      entry.observations++;
      let last = entry.locations.at(-1);
      if (last?.to === version) {
        last.lines.push(i+1);
      } else {
        entry.locations.push({ from:version, to:version, lines:[i+1] });
      }
    }
  }
  values() {
    return Array.from(this.#entries.values(), entry => {
      const spans = [];
      for (const loc of entry.locations) {
        const prev = spans.at(-1);
        if (prev?.to === loc.from-1 && prev.lines.join() === loc.lines.join()) prev.to = loc.to;
        else spans.push({ ...loc });
      }
      return { ...entry, locations:spans };
    });
  }
}
