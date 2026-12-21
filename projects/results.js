import {mountFeed} from './notes/feed.js';
import { csv, download } from '../exporters/download.js';

const $ = id => document.getElementById(id);
const node = (tag, text = '', style = '') => {
  const el = document.createElement(tag);
  el.textContent = text;
  if (style) el.className = style;
  return el;
};
const perPage = 20;
let current = null, output = null, filtered = [], page = 0, stamp = 0;
let allColumns = [], activeColumns = [];
let onResultStateChange = null;
let toastNotify = null;
let useCards = false;

function resultCard(item, spec, select) {
  const card = node('article', '', 'pw-result-card');
  const head = node('div', '', 'pw-card-line');
  const title = node('button', item[spec.title], 'pw-result-title');
  title.type = 'button';
  head.append(title, node('b', item[spec.accent]));
  card.append(head);
  const tags = String(item[spec.tags] || '').split(' · ').filter(Boolean);
  if (tags.length) {
    const group = node('div', '', 'pw-card-tags');
    for (const tag of tags) group.append(node('span', tag));
    card.append(group);
  }
  const info = node('div', '', 'pw-card-line');
  info.append(node('span', item[spec.subtitle]), node('small', item[spec.location]));
  const footer = node('div', '', 'pw-card-line');
  footer.append(node('span', item[spec.badge], 'pw-tag'));
  const address = item[spec.link];
  if (typeof address === 'string' && /^https:\/\//i.test(address)) {
    const link = node('a', '查看原页');
    link.href = address;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    footer.append(link);
  }
  const details = node('button', '详情', 'pw-detail-btn');
  details.type = 'button';
  details.onclick = () => showDetails(item);
  card.onclick = event => {
    if (event.target.closest('a') || event.target === details) return;
    select(card, item);
  };
  footer.append(details);
  card.append(info, footer);
  return card;
}

function cardSummary(item, spec) {
  const pane = node('div', '', 'pw-result-summary');
  const head = node('div', '', 'pw-card-line');
  head.append(node('strong', item[spec.title]), node('b', item[spec.accent]));
  pane.append(head, node('p', [item[spec.subtitle],item[spec.location],item[spec.tags]].filter(Boolean).join(' · ')));
  const tags = node('div', '', 'pw-card-tags');
  for (const value of String(item[spec.skills] || '').split(' · ').filter(Boolean)) {
    tags.append(node('span', value));
  }
  pane.append(node('h3', spec.body), tags, node('div', item[spec.body] || '仅有列表信息，可查看原页。', 'pw-result-description'));
  return pane;
}

function showDetails(item) {
  const fields = $('projectFields');
  fields.replaceChildren();
  const spec = current?.cardView;
  const rich = spec?.body && !!item[spec.body];
  if (rich) {
    const summary = node('dd');
    summary.append(cardSummary(item, spec));
    fields.append(node('dt', '详情'), summary);
  }
  for (const [key, value] of Object.entries(item)) {
    if (rich && [spec.title,spec.subtitle,spec.accent,spec.tags,spec.location,spec.skills,spec.body].includes(key)) continue;
    fields.append(node('dt', key), node('dd', value || '—', key.includes('Path') ? 'pw-code-path' : ''));
  }
  $('projectDetails').showModal();
  fields.scrollTop = 0;
  $('projectDetails').scrollTop = 0;
}

function projectRows(rows) {
  const cols = activeColumns.length ? activeColumns : allColumns;
  return rows.map(row => {
    const picked = {};
    for (const col of cols) picked[col] = Object.hasOwn(row, col) ? row[col] : '';
    return picked;
  });
}

function toTsv(rows) {
  const cols = activeColumns.length ? activeColumns : allColumns;
  if (!cols.length || !rows.length) return '';
  const cleanCell = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  const lines = [
    cols.map(cleanCell).join('\t'),
    ...rows.map(r => cols.map(c => cleanCell(r[c])).join('\t'))
  ];
  return lines.join('\r\n');
}

function renderColumnPicker() {
  const box = $('columnCheckboxes');
  box.replaceChildren();
  $('columnCountInfo').textContent = '已选 ' + activeColumns.length + ' / ' + allColumns.length + ' 列（应用于表格预览、复制与导出）';
  for (const col of allColumns) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = activeColumns.includes(col);
    input.onchange = () => {
      if (input.checked) {
        if (!activeColumns.includes(col)) activeColumns = allColumns.filter(c => c === col || activeColumns.includes(c));
      } else if (activeColumns.length > 1) {
        activeColumns = activeColumns.filter(c => c !== col);
      } else {
        input.checked = true;
        return;
      }
      $('columnCountInfo').textContent = '已选 ' + activeColumns.length + ' / ' + allColumns.length + ' 列（应用于表格预览、复制与导出）';
      refilter();
    };
    label.append(input, document.createTextNode(col));
    box.append(label);
  }
}

function render() {
  if (!current) return;
  const start = page * perPage, end = Math.min(filtered.length, start + perPage);
  const columns = activeColumns.length ? activeColumns : current.columns;
  const shownCols = current.cardView ? columns : columns.slice(0, 8);
  const cards = $('projectResultCards');
  cards.replaceChildren();
  cards.hidden = !useCards || !filtered.length;
  $('projectLayout').hidden = !current.cardView || !output?.rows.length;
  $('projectLayout').textContent = useCards ? '表格' : '卡片';
  $('projectTableWrap').hidden = useCards || !filtered.length;
  $('projectEmpty').hidden = !!filtered.length;
  $('projectEmptyTitle').textContent = !output ? '等待运行' :
    output.rows.length ? '没有符合筛选条件的结果' : '本次未提取到记录';
  $('projectEmptyNote').textContent = !output ? '确认已打开目标网页，点击上方「运行插件」开始采集。' :
    output.rows.length ? '尝试清空搜索词或切换筛选分组。' : current.cardView ? '请核对网站列表、站内搜索和本地筛选条件。' : '可尝试开启「重刷页面以捕获首屏接口」或调整滚动选项后重试。';

  const hasData = filtered.length > 0;
  $('exportCsv').disabled = $('exportJson').disabled = $('copyTsv').disabled = !hasData;
  $('toggleColumns').disabled = !allColumns.length;
  $('projectPrev').disabled = page === 0;
  $('projectNext').disabled = end >= filtered.length;
  $('projectPageNo').textContent = hasData ? (page + 1) + ' / ' + Math.ceil(filtered.length / perPage) : '—';
  $('projectRange').textContent = hasData ? (start + 1) + '–' + end + ' 条 / 共 ' + filtered.length + ' 条' : '0 条结果';

  if (useCards) {
    $('projectBody').replaceChildren();
    const spec = current.cardView;
    const list = node('div', '', 'pw-result-list');
    const preview = node('aside', '', 'pw-result-preview');
    cards.append(list);
    if (spec.body && filtered.length) cards.append(preview);
    function select(card, item) {
      if (!preview.clientWidth) return showDetails(item);
      list.querySelector('[aria-current]')?.removeAttribute('aria-current');
      card.setAttribute('aria-current', 'true');
      preview.replaceChildren(cardSummary(item, spec));
      preview.scrollTop = 0;
    }
    for (const item of filtered.slice(start, end)) list.append(resultCard(item, spec, select));
    if (spec.body && filtered.length) {
      list.firstChild.setAttribute('aria-current', 'true');
      preview.append(cardSummary(filtered[start], spec));
    }
    cards.scrollTop = 0;
    return;
  }
  const header = node('tr');
  for (const label of ['#', ...shownCols, '操作']) {
    const th = node('th', label);
    th.dataset.key = label;
    header.append(th);
  }
  $('projectHead').replaceChildren(header);

  const body = $('projectBody');
  body.replaceChildren();
  for (let i = start; i < end; i++) {
    const item = filtered[i], tr = node('tr');
    tr.append(node('td', String(i + 1)));
    for (const k of shownCols) {
      const td = node('td');
      const value = item[k] || (k === '正文' && item['图片地址'] ? '[图片]' : '—');
      const type = k === '层级' ? 'pw-tag' + (value === '回复' ? ' reply' : '') :
        'pw-cell' + (['发布时间', '链接'].includes(k) ? ' muted' : '');
      const text = node('span', value, type);
      text.title = String(value);
      td.append(text);
      tr.append(td);
    }
    const open = node('button', '详情', 'pw-detail-btn');
    open.type = 'button';
    open.onclick = () => showDetails(item);
    const td = node('td');
    td.append(open);
    tr.append(td);
    body.append(tr);
  }
}

function refilter() {
  if (!current) return;
  page = 0;
  const term = $('projectSearch').value.trim().toLocaleLowerCase();
  const type = $('projectFilter').value;
  const searchKeys = activeColumns.length ? activeColumns : current.columns;
  filtered = (output?.rows || []).filter(row =>
    (!type || row[current.filter] === type) &&
    (!term || searchKeys.some(k => String(row[k] ?? '').toLocaleLowerCase().includes(term)))
  );
  render();
  onResultStateChange?.(getSelectionSnapshot());
}

export function getSelectionSnapshot() {
  return {
    hasRows: filtered.length > 0,
    filterValue: $('projectFilter')?.value || '',
    filteredRows: filtered,
    activeColumns: [...activeColumns],
    allColumns: [...allColumns]
  };
}

export function initResultsUI({ onStateChange, notify } = {}) {
  onResultStateChange = onStateChange;
  toastNotify = notify;
  $('closeProjectDetails').onclick = () => $('projectDetails').close();
  $('projectLayout').onclick = () => {
    useCards = !useCards;
    render();
  };
  $('projectPrev').onclick = () => { if (page > 0) { page--; render(); } };
  $('projectNext').onclick = () => { if ((page + 1) * perPage < filtered.length) { page++; render(); } };
  $('projectSearch').oninput = $('projectFilter').onchange = refilter;

  $('toggleColumns').onclick = () => {
    $('columnPicker').hidden = !$('columnPicker').hidden;
  };
  $('selectAllCols').onclick = () => {
    activeColumns = [...allColumns];
    renderColumnPicker();
    refilter();
  };
  $('selectCoreCols').onclick = () => {
    const core = (current?.selectedColumns || current?.columns || []).filter(c => allColumns.includes(c));
    activeColumns = core.length ? core : allColumns.slice(0, 6);
    renderColumnPicker();
    refilter();
  };

  $('copyTsv').onclick = async () => {
    if (!filtered.length) return;
    const text = toTsv(filtered);
    try {
      await navigator.clipboard.writeText(text);
      toastNotify?.('已复制 ' + filtered.length + ' 行（' + activeColumns.length + ' 列），可直接粘贴到 Excel 或飞书表格');
    } catch {
      download('PageWeave-' + current.id + '-' + stamp + '.tsv', text, 'text/tab-separated-values;charset=utf-8');
      toastNotify?.('剪贴板受限，已直接下载 TSV 表格文件');
    }
  };

  for (const ext of ['Csv', 'Json']) {
    $('export' + ext).onclick = () => {
      if (!filtered.length || !current) return;
      const lower = ext.toLowerCase();
      const projected = projectRows(filtered);
      const name = 'PageWeave-' + current.id + '-' + stamp + '.' + lower;
      if (lower === 'csv') download(name, csv(projected), 'text/csv;charset=utf-8');
      else download(name, JSON.stringify(projected, null, 2), 'application/json;charset=utf-8');
    };
  }
}

export function projectMessage(text = '') {
  $('projectMessage').textContent = text;
  $('projectMessage').hidden = !text;
}

export function showResult(project, result = null) {
  current = project;
  useCards = !!project.cardView;
  output = result;
  stamp = Date.now();
  const rows = result?.rows || [];
  const feed=$('noteFeed');
  const wrap=feed.closest('.pw-data-card');
  const rich=project.id==='xhs-comments' && (result?.posts?.length || rows.length);
  const switchView=visible=>{
    wrap.classList.toggle('notes-mode',!!visible);
    feed.hidden=!visible;
    $('noteBack').hidden=!rich || !!visible;
  };
  switchView(rich);
  if (rich) {
    mountFeed(feed,result,{table:()=>{switchView(false);wrap.scrollIntoView({block:'start'});}});
    $('noteBack').onclick=()=>{switchView(true);wrap.scrollIntoView({block:'start'});};
  } else {
    feed.release?.();
    feed.shadowRoot?.replaceChildren();
  }
  allColumns = rows.length ? [...new Set(rows.flatMap(r => Object.keys(r || {})))] : [];
  if (allColumns.length) {
    const preferred = (project.selectedColumns?.length ? project.selectedColumns : allColumns);
    const valid = preferred.filter(c => allColumns.includes(c));
    // Default: for universal API tap, select all discovered fields for export while keeping core columns first
    activeColumns = valid.length ? valid : [...allColumns];
    renderColumnPicker();
  } else {
    activeColumns = [];
    $('columnPicker').hidden = true;
  }

  $('projectSearch').value = '';
  $('projectSearch').placeholder = project.cardView ? '搜索已采集结果' : '搜索' + project.columns.filter(k => k !== project.filter).slice(0, 2).join('、');
  $('projectFilter').replaceChildren(new Option('全部' + project.filter, ''));
  const distinctGroups = [...new Set(rows.map(row => row[project.filter]).filter(Boolean))];
  for (const name of distinctGroups) {
    $('projectFilter').append(new Option(name, name));
  }
  if (project.id === 'universal-api-tap' && distinctGroups.length === 1) {
    $('projectFilter').value = distinctGroups[0];
  }
  $('projectSearch').disabled = $('projectFilter').disabled = !rows.length;
  $('projectMetrics').replaceChildren();
  for (const [label, num] of result?.metrics || [['已读取', '—']]) {
    const item = node('div', label, 'pw-metric');
    item.append(node('strong', String(num)));
    $('projectMetrics').append(item);
  }
  $('projectRunInfo').textContent = result ?
    new Date(stamp).toLocaleTimeString('zh-CN', { hour12: false }) + (result.stopped ? ' 已结束' : ' 完成') : '';
  projectMessage(result?.notices?.join(' ') || '');
  refilter();
}
