import { RecordIndex, TextIndex, applyPatch, diffSummary, revisionFor } from '../services/history.js';

function chunks(zip, folder, records, maxCount = 150) {
  const files = [];
  let lines = [], size = 0, index = 0;
  function flush() {
    if (!lines.length) return;
    const file = folder + '/' + String(files.length + 1).padStart(4,'0') + '.jsonl';
    zip.add(file,lines.join('\n') + '\n');
    const first = records[index], last = records[index+lines.length-1];
    files.push({ file, offset:index, count:lines.length, firstSeq:first.seq, lastSeq:last.seq,
      firstAt:first.at, lastAt:last.at, firstVersion:first.number, lastVersion:last.number });
    index += lines.length;
    lines = [];
    size = 0;
  }
  for (const record of records) {
    const line = JSON.stringify(record);
    if (size + line.length > 90000 || lines.length === maxCount) flush();
    lines.push(line);
    size += line.length;
  }
  flush();
  return files;
}

function legacyRevisions(page) {
  const history = [];
  let previous;
  for (const version of page.versions || []) {
    const current = { capturedAt:version.capturedAt, dom:version };
    history.push(revisionFor(current,previous,0));
    previous = current;
  }
  history.push(revisionFor(page,previous,0));
  return history;
}

export function writeHistory(zip, folder, page, stream, doc) {
  const changes = [], revisions = [], frames = [];
  for (const item of stream) {
    if (item.type === 'changes') changes.push(...item.changes);
    else if (item.type === 'revision') revisions.push(item);
    else if (item.type === 'frame') frames.push(item);
  }
  if (!revisions.length) revisions.push(...legacyRevisions(page));
  const index = new RecordIndex(), texts = new TextIndex();
  const roots = [];
  let currentRows = [];
  const paths = new Map();
  const totals = { add:0, remove:0, modify:0 };
  for (const change of changes) {
    totals[change.op]++;
    const key = change.path;
    if (!paths.has(key)) paths.set(key, { path:key, add:0, remove:0, modify:0, first:change.seq });
    const stat = paths.get(key);
    stat[change.op]++;
    stat.last = change.seq;
  }
  let previous = '', cursor = 0;
  const diffs = [];
  const versions = [];
  const series = [];
  const byContent = new Map();
  for (const [i, revision] of revisions.entries()) {
    const { at, seq, patch } = revision;
    const html = applyPatch(previous,patch);
    const start = cursor;
    while (cursor < changes.length && changes[cursor].seq <= seq) cursor++;
    const subset = changes.slice(start,cursor);
    const diff = i ? diffSummary(revision,previous,subset) : null;
    const number = i+1;
    const contentChanged = !i || previous !== html;
    if (contentChanged) {
      const file = folder + 'history/' + String(number).padStart(4,'0') + '.html.txt';
      if (!byContent.has(html)) {
        byContent.set(html,file);
        if (html === page.dom.html) byContent.set(html,folder + 'structure.html.txt');
        else zip.add(file,html);
      }
    }
    const file = byContent.get(html);
    versions.push({ number, at, file, nodes:revision.nodes, truncated:revision.truncated,
      changed:contentChanged, throughSeq:seq });
    if (i) {
      diffs.push({ number, previousFile: versions[i-1].file, file, ...diff });
      if (contentChanged) series.push({ number, at, ...patch });
    }
    currentRows = revision.rows ?? currentRows;
    for (const row of currentRows) index.observe(row,at);
    texts.observe(html,number);
    for (const root of revision.roots || []) roots.push({ number,at,...root });
    previous = html;
  }
  const rows = index.values(), textRecords = texts.values();
  const history = {
    schema:1, versions, diffFile:folder + 'diffs.json', baseline:versions[0].file,
    patches:chunks(zip,folder + 'patches',series,20),
    componentChanges:chunks(zip,folder + 'components',roots,60),
    unmatchedChanges:changes.length - cursor,
    matchesLatest:previous === page.dom.html
  };
  const manifest = {
    schema:1, count:changes.length, totals, skipped:doc.skippedChanges || 0,
    distinctPaths:paths.size, files:chunks(zip,folder + 'changes',changes),
    paths:chunks(zip,folder + 'paths',[...paths.values()]),
    uniqueTexts:textRecords.length, deduplicatedTexts:chunks(zip,folder + 'texts',textRecords),
    rowObservations:index.observations, uniqueRows:rows.length,
    deduplicatedRows:chunks(zip,folder + 'records',rows)
  };
  zip.json(folder+'history.json',history);
  zip.json(folder+'diffs.json',diffs);
  zip.json(folder+'changes.json',manifest);
  const sample = [...paths.values()].sort((a,b) => (b.add+b.remove+b.modify) - (a.add+a.remove+a.modify)).slice(0,8);
  const summary = {
    versions:versions.length, distinctStructures:byContent.size, changes:changes.length, totals,
    uniqueTexts:textRecords.length, componentChanges:roots.length,
    uniqueRows:rows.length, rowObservations:index.observations, skippedChanges:manifest.skipped,
    unmatchedChanges:history.unmatchedChanges, matchesLatest:history.matchesLatest
  };
  zip.json(folder+'brief.json',{
    title:page.title,url:page.url,summary,
    sections:page.headings.slice(0,12).map(item => item.text.slice(0,100)),
    samples:rows.slice(0,3).map(item => Object.fromEntries(Object.entries(item.row).slice(0,8)
      .map(([key,value]) => [key,String(value).slice(0,100)]))),
    activePaths:sample, history:folder+'history.json', changeIndex:folder+'changes.json'
  });
  return { summary, frames };
}