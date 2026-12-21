import { renderTrace } from './trace.js';
import { categories,groupNetwork } from '../services/network.js';
import { downloadNetwork } from '../exporters/network.js';
import { graphFor, countsFor, actionPairs } from '../services/report.js';
import { download, csv } from '../exporters/download.js';
import { exportExtension } from '../exporters/project.js';

export const clock = time => new Date(time).toLocaleTimeString('zh-CN', {hour12:false});
export const format = n => n.toLocaleString('zh-CN');
export function el(tag, value = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}
export function button(label, action, className) {
  const node = el('button', label, className);
  node.onclick = action;
  return node;
}
function detail(label, value) {
  const line = el('div', '', 'detail');
  line.append(el('span', label), el('span', value || '—'));
  return line;
}
function block(...nodes) {
  const box = el('div', '', 'block');
  box.append(...nodes);
  return box;
}
function disclosure(name, value) {
  const node = el('details');
  node.append(el('summary', name), el('pre', value));
  return node;
}
const note = text => el('p', text, 'note');
const empty = text => el('div', text, 'empty');
const record = (host, name, data) => download(host + '-' + name + '.json', JSON.stringify(data, null, 2), 'application/json');
const modes = {
  dom: [['landmarks','元素定位'],['controls','交互控件'],['components','动态组件'],['openRoots','开放组件'],['fragments','动态片段'],['links','页面链接'],['images','图片'],['headings','标题层级'],
    ['frames','内嵌页面'],['text','正文'],['html','DOM 快照']],
  assets: [['entries','资源时序'],['scripts','脚本清单'],['styles','样式清单']],
  linksTrace:[['all','全部操作'],['click','点击'],['linked','含请求的操作'],['change','控件变化'],['submit','表单提交'],['scroll','滚动']],
  events: [['all','全部操作'],['click','点击'],['change','控件变化'],['submit','提交'],['result','操作后状态'],['activate','切换标签'],['scroll','滚动'],['mutation','页面变化'],['page','页面进入']]
};
export function options(view, page) {
  if (view === 'lists') return page.groups.map((group, index) =>
    [String(index), (index + 1) + ' · ' + group.rule.name + ' (' + group.rows.length + ')']);
  return modes[view] || [];
}

function overview({ root, page, session, switchView }) {
  const { dom, viewport, assets, groups } = page;
  const doc = session.documents.find(d => d.id === page.id);
  if (page.limits.length || session.logLimited) {
    const limits = [...page.limits];
    if (session.logLimited) limits.push('档案已达 20,000 条操作记录上限');
    root.append(el('p', limits.join(' · '), 'warning'));
  }
  root.append(el('h2','页面信息'), block(
    detail('路径', page.url),
    detail('语言', page.lang),
    detail('视口', viewport.width + ' × ' + viewport.height),
    detail('页面高度', viewport.scrollHeight + ' px'),
    detail('交互控件', page.controls ? String(page.controls.length) : '旧档案未收录'),
    detail('结构快照',format(doc?.revisionCount || (page.versions?.length || 0) + 1)),
    detail('DOM 变更',doc?.revisionCount ? format(doc.changeCount || 0) : '旧档案未统计'),
    detail('链接 / 图片', page.links.length + ' / ' + page.images.length),
    detail('脚本 / 样式', assets.scriptCount + ' / ' + assets.styleCount),
    detail('开放的 Shadow DOM', String(dom.shadowRoots)),
    detail('参数名', page.queryKeys.join('、'))
  ));
  if (page.description) root.append(note(page.description));
  if (page.collectedRows?.length) {
    root.append(block(el('h3','本页累计 ' + format(page.collectedRows.length) + ' 条去重记录'),
      note('自动识别的候选行可能包含重复项或导航。AI 可直接读取结构快照。'),
      button('导出累计 JSON', () => record(new URL(session.origin).hostname, 'collected', page.collectedRows))));
  }
  if (groups.length) {
    root.append(el('h2','候选列表 · 仅供参考'));
    const group = groups[0];
    root.append(block(el('h3', group.rule.name), note(group.rule.fields.map(f => f.name).join('、')),
      button('查看 ' + groups.length + ' 组列表并生成扩展', () => switchView('lists'), 'full')));
  }
  root.append(el('h2','采集范围'),block(
    detail(session.scope==='single'?'本页记录':'本次访问',session.documents.length+(session.scope==='single'?' 份':' 页')),
    detail('全部操作与变化', format(session.eventCount) + ' 条'),
    detail('开始时间', new Date(session.createdAt).toLocaleString('zh-CN')),
    note('进入「报告」查看快照差异和变更路径。只处理已加载的页面，不会自动打开链接。'),
    note('表单值、请求正文和 URL 查询值不归档。页面文字与路径仍可能包含个人信息，分享前请检查。')
  ));
}

function renderLists({ root, page, session, filter, run }) {
  const group = page.groups[Number(filter)];
  if (!group) {
    root.append(empty('尚未识别到重复列表。加载列表后更新快照，或在「结构」中查看链接、图片和正文。'));
    return;
  }
  const { rule, rows, total } = group;
  const site = new URL(session.origin).hostname;
  const heading = el('div','','section-heading');
  heading.append(el('h2', '已提取 ' + rows.length + ' 行'), el('small', '匹配 ' + total + ' 项'));
  root.append(heading);
  const actions = el('div','','actions');
  actions.append(
    button('生成独立扩展', () => run(() => exportExtension({ origin: new URL(page.url).origin }, rule)), 'primary'),
    button('CSV', () => download(site + '.csv', csv(rows), 'text/csv;charset=utf-8')),
    button('JSON', () => record(site, 'list', rows))
  );
  root.append(actions, note('扩展将复用当前列表的定位规则。请先核对下方预览，网页结构改变后需要重新生成。'));
  const box = el('div','','table-box');
  const table = el('table');
  const head = table.createTHead().insertRow();
  for (const field of rule.fields) head.append(el('th', field.name));
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    for (const field of rule.fields) {
      const value = row[field.name] || '—';
      const cell = el('div',value);
      cell.title = value;
      tr.insertCell().append(cell);
    }
  }
  box.append(table);
  root.append(box, disclosure('查看匹配规则', JSON.stringify(rule,null,2)));
}

function describeEvent(item) {
  switch (item.type) {
    case 'page': return ['进入页面', item.path];
    case 'click': return [(item.inferred?'推断点击':item.button===1?'中键点击':'点击')+' · ' + item.target.tag, item.target.label || item.target.selector];
    case 'submit': return ['提交表单', item.target.selector || '表单'];
    case 'activate': return ['切换标签', item.trackId];
    case 'result': return ['操作后状态', '浮层 ' + item.after.overlays.length + ' · 页面高度 ' + item.after.height + ' px'];
    case 'change': return ['控件变化', item.target.selector];
    case 'scroll': return ['滚动 · ' + item.container, '纵向 ' + item.top + ' px，横向 ' + item.left + ' px'];
    case 'mutation': return ['页面变化', '新增 ' + item.added + '  ·  移除 ' + item.removed + '  ·  更新 ' + item.changed +
      (item.samples.length ? '\n' + item.samples.join(' / ') : '')];
    default: return ['记录已合并','短时间内操作过多，部分事件已省略'];
  }
}
function formatItem(item, key, view) {
  if (view === 'events') {
    const [label, value] = describeEvent(item);
    return [clock(item.at) + '  ' + label, value];
  }
  switch (key) {
    case 'openRoots': return [item.tag + ' · ' + item.selector, item.html.slice(0,500)];
    case 'fragments': return [clock(item.at) + ' · ' + item.tag, item.text];
    case 'components': return [item.kind + (item.visible ? ' · 可见' : ' · 隐藏'),item.selector];
    case 'controls': return [item.tag + ' · ' + (item.label || item.type || '未命名控件'), item.selector];
    case 'landmarks': return [item.tag + ' · ' + (item.label || item.role || '无文本'), item.selector + '\n' + item.xpath];
    case 'links': return [item.text || '无标题链接',item.path];
    case 'images': return [item.alt || item.width + ' × ' + item.height, item.path];
    case 'headings': return [item.tag,item.text];
    case 'frames': return [item.title || 'iframe', item.path || '未提供地址'];
    case 'scripts': return [item.type + (item.defer ? ' · defer' : '') + (item.async ? ' · async' : ''),
      item.inline ? '内联脚本 · ' + item.inlineLength + ' 字符' : item.path || '非 HTTP 脚本'];
    case 'styles': return [item.disabled ? '禁用' : '启用',item.path || '内联样式'];
    default: return [item.type + ' · ' + item.durationMs + ' ms' + (item.status ? ' · ' + item.status : ''),item.path];
  }
}
function renderEntries({ root, view, page, filter, search, events }) {
  const query = search.trim().toLowerCase();
  if (filter === 'html' || filter === 'text') {
    const full = page.dom[filter];
    const output = query ? full.split('\n').filter(line => line.toLowerCase().includes(query)).join('\n') : full;
    root.append(block(el('pre',output || '没有匹配的内容')));
    return;
  }
  if (view === 'assets') root.append(note('资源时序来自浏览器性能记录。路径已移除查询值，只保留资源信息，不下载源码。'));
  if (view === 'events') root.append(note('显示所选页面最近 250 条记录，完整时间线见 AI 项目包中的 timeline.json。'));
  const source = view === 'events' ? events.filter(item => filter === 'all' || item.type === filter)
    : view === 'dom' ? (page[filter] || []) : page.assets[filter];
  const rows = source.filter(item => !query || JSON.stringify(item).toLowerCase().includes(query));
  if (!rows.length) {
    root.append(empty(query ? '没有匹配的记录' : '此分类暂无记录'));
    return;
  }
  const title = el('div','','section-heading');
  title.append(el('h2',rows.length + ' 条记录'),button('导出 JSON',() => record('PageWeave',filter,rows)));
  const container = block();
  root.append(title,container);
  let shown = 0;
  const more = button('再显示 50 条',append,'full');
  function append() {
    for (const item of rows.slice(shown, shown + 50)) {
      const [label,value] = formatItem(item,filter,view);
      const line = el('div','','item');
      line.append(el('h3',label),el('code',value));
      container.append(line);
    }
    shown += 50;
    if (shown < rows.length) root.append(more);
    else more.remove();
  }
  append();
}

const transitionLabels = {
  start:'起始页', navigation:'页面跳转', route:'站内路由', 'new-tab':'新标签', 'manual-tab':'手动关联'
};
const imageURLs = [];
const frameReasons = {
  superseded:'被同批次的后续操作取代', late:'事件到达过晚', 'page-changed':'画面或当前操作已变化',
  'rate-limit':'达到浏览器截图频率上限', 'capture-denied':'截图权限不足或浏览器拒绝'
};
function imagePreview({ blob,capturedAt }, caption) {
  const image = el('img','','captureImage');
  image.src = URL.createObjectURL(blob);
  imageURLs.push(image.src);
  image.alt = caption + ' ' + clock(capturedAt);
  return block(image,button('保存图片 · ' + clock(capturedAt), () => download('PageWeave-' + capturedAt + '.jpg', blob)));
}
function changePreview(name, value, removed = false) {
  const text = value == null ? '（无）' : typeof value === 'object' ? value.html ?? value.text : value;
  const shown = text === '' ? '（空）' : String(text);
  return el('div', name + '  ' + shown.slice(0,600) + (value?.truncated || shown.length > 600 ? '…' : ''),
    'difference' + (removed ? ' removed' : ''));
}
function renderHistory(root, recent, doc, page, compare) {
  const { versions = [], changes = [] } = recent;
  if (!versions.length && !changes.length) return;
  root.append(el('h2','快照历史与变更路径'), block(
    detail('快照 / DOM 变更',format(doc.revisionCount || versions.length) + ' / ' + format(doc.changeCount || 0)),
    detail('操作截图 / 缺帧',(doc.autoCaptured || 0) + ' / ' + (doc.frameMisses || 0))
  ));
  if (doc.skippedChanges) root.append(el('p',format(doc.skippedChanges) + ' 个变更超出缓冲上限，未保存。','warning'));
  if (compare && versions.length > 1) root.append(button('对比任意两版',() => compare(page.id),'full'));
  const baseline = [...(page.versions || [])].reverse();
  for (const { at,previousAt,patch,nodes } of versions) {
    const diff = el('details');
    diff.dataset.actionId = 'version-' + at;
    const changed = patch.remove || patch.insert.length;
    const title = !previousAt ? '首份快照' : !changed ? '结构相同' :
      '替换区段 −' + format(patch.remove) + ' / +' + format(patch.insert.length) + ' 字符';
    diff.append(el('summary',clock(at) + ' · ' + title), note(format(nodes) + ' 个节点'));
    if (changed && previousAt) {
      const prior = baseline.shift();
      if (prior) diff.append(changePreview('之前',prior.html.slice(patch.start,patch.start+patch.remove),true));
      else diff.append(note('较早版本的原文见导出包中的 history.json'));
      diff.append(changePreview('之后',patch.insert));
    }
    root.append(diff);
  }
  if (changes.length) root.append(note('近期变更按时间倒序显示。删除项保留原路径，完整记录见 changes.json。'));
  for (const item of changes) {
    const node = el('details');
    node.dataset.actionId = 'change-' + item.seq;
    const name = { add:'新增', remove:'删除', modify:'修改' }[item.op];
    const target = item.attribute || item.after?.tag || item.before?.tag || '文本';
    node.append(el('summary',clock(item.at) + ' · ' + name + ' · ' + target + '  #' + item.seq),
      el('h3','Path'),el('code',item.path,'tracePath'),el('h3','XPath'),
      el('code',[...item.hostXPaths,item.xpath].join(' >>> '),'tracePath'));
    if (item.valuesOmitted) node.append(note('此属性仅记录变化类型，省略属性值。'));
    if ('before' in item) node.append(changePreview('之前',item.before,true));
    if ('after' in item) node.append(changePreview('之后',item.after));
    if (item.actionId) node.append(note('关联操作 ' + item.actionId));
    root.append(node);
  }
}
function renderReport({ root, session, page, events, openPage, recent = {}, compare }) {
  const graph = graphFor(session);
  const stats = countsFor(session);
  const tabCount = stats.tabs;
  const total = session.documents.length;
  const modern = !!session.tracks;
  const sum = key => session.documents.reduce((n,d) => n + (d[key] || 0),0);
  root.append(el('h2','本轮记录范围'), block(
    detail(session.scope==='single'?'记录 / 标签页':'页面 / 标签页',total + ' / ' + tabCount),
    detail('操作 / 变更批次', modern ? stats.actions + ' / ' + (stats.counts.mutation || 0) : '旧档案未统计'),
    detail('历史快照 / DOM 变更',format(sum('revisionCount')) + ' / ' + format(sum('changeCount'))),
    detail('关键帧 / 缺帧',sum('autoCaptured') + ' / ' + sum('frameMisses')),
    detail('页面关系', graph.edges.length ? graph.edges.length + ' 条' : '未观察到跳转'),
    detail('手动截图', stats.screenshots ? stats.screenshots + ' 张' : '未保存'),
    detail('有截断提示的页面', modern ? String(session.documents.filter(d => d.limits?.length || d.contextLimited || d.counts?.overflow || d.skippedChanges).length) : '旧档案未统计')
  ));
  if (session.gaps?.length) {
    const unresolved = session.gaps.filter(g => !g.resolvedAt);
    const resolved = session.gaps.length - unresolved.length;
    if (resolved) root.append(note(resolved + ' 次未接入后已恢复，接入前的内容可能缺失。'));
    if (unresolved.length) root.append(el('p',unresolved.length + ' 次尚未接入。' + unresolved.at(-1).reason,'warning'));
  }
  if (session.logLimited) root.append(el('p','操作记录已达上限，后续事件未保存','warning'));
  if (session.windowId) root.append(note('仍在录制。导出包含截至打包时已保存的记录。'));
  if (modern && !stats.actions) root.append(note(session.segments?.length === 0 ? '本档案仅包含页面采集。' : '尚未记录到操作。'));
  root.append(el('h2',session.scope==='single'?'本页记录':'页面关系'));
  for (const node of graph.nodes) {
    const edge = graph.edges.find(e => e.to === node.id);
    const source = graph.nodes.find(n => n.id === edge?.from);
    const item = button('', () => openPage(node.id), 'route' + (node.id === page.id ? ' current' : ''));
    const label = el('span',node.title);
    const segment = session.segments?.find(s => s.id === node.segmentId);
    const relation = transitionLabels[edge?.kind] || (segment?.name || '页面快照');
    label.append(el('small',node.track + ' · ' + relation + (source ? ' · 来自第 ' + source.index + ' 页' : '')));
    item.append(el('strong',String(node.index).padStart(2,'0')),label);
    root.append(item);
  }
  root.append(el('h2','所选页面'));
  const pairs = actionPairs([...events].reverse());
  const complete = pairs.filter(item => item.before && item.after).length;
  root.append(block(detail('DOM / 资源',page.dom.count + ' / ' + page.assets.entries.length),
    detail('控件',page.controls ? String(page.controls.length) : '未收录'),
    detail('开放组件 / 动态片段', (page.openRoots?.length || 0) + ' / ' + (page.fragments?.length || 0)),
    detail('前后状态齐全', pairs.length ? complete + ' / ' + pairs.length : '暂无操作'),
    note('侧栏按本页最近 250 条事件统计，完整记录见导出包。')));
  if (page.limits.length) root.append(el('p',page.limits.join(' · '),'warning'));
  renderHistory(root,recent,session.documents.find(d => d.id === page.id) || {},page,compare);
  if (pairs.length) root.append(el('h2','近期操作与关键帧'));
  const visibleFrames = new Set();
  for (const item of pairs.reverse().slice(0,12)) {
    const [label] = describeEvent(item);
    const node = el('details');
    node.dataset.actionId = item.actionId || String(item.at);
    node.append(el('summary',clock(item.at) + ' · ' + label + ' · ' + item.mutationIndices.length + ' 组相关变化'));
    if (item.frame?.status === 'missed') {
      node.append(note('缺帧 · ' + (frameReasons[item.frame.reason] || item.frame.reason)));
    } else if (item.frame?.status === 'saved') {
      const frame = recent.frames?.find(f => f.actionId === item.actionId);
      if (frame) {
        visibleFrames.add(frame.actionId);
        node.append(imagePreview(frame,'操作截图'));
      } else node.append(note('已保存，原图见导出包中的 keyframes 目录。'));
    }
    if (item.actionId) node.append(note('操作 ' + item.actionId));
    for (const [name, state] of [['操作时',item.before],['操作后',item.after]]) {
      node.append(el('h3',name),el('pre',state ? JSON.stringify(state,null,2) : '未记录到状态'));
    }
    root.append(node);
  }
  for (const frame of recent.frames || []) {
    if (!visibleFrames.has(frame.actionId)) root.append(imagePreview(frame,'操作截图'));
  }
  if (page.screenshots?.length) root.append(el('h2','本页手动截图'));
  for (const shot of page.screenshots || []) root.append(imagePreview(shot,'手动截图'));
}

function renderNetwork({ root,recent = {},run }) {
  const guide = block(el('h3','实时网络监听'),
    el('p','1. 在目标标签页按 F12，选择 PageWeave 页签。'),
    el('p','2. 点「开始监听」后操作或刷新网页。'),
    el('p','3. 需要操作关联时，勾选「响应样本」并手动录制，到侧栏「关联」查看。'),
    el('p','4. 单独保存清单时，点「加入本页档案」后在此查看。'),
    note('手动清单只保留请求摘要。自动关联和响应样本在「关联」中单独展示。'));
  guide.classList.add('netGuide');
  root.append(guide);
  const {network,clear} = recent;
  if (!network) {
    root.append(empty('本页尚未关联网络清单。'));
    return;
  }
  root.append(el('h2',network.rows.length + ' 条请求 · ' + clock(network.at) + ' 保存'));
  for (const [key,rows] of groupNetwork(network.rows)) {
    const box = el('details');
    box.dataset.actionId = 'network-' + key;
    box.append(el('summary',categories[key] + ' · ' + rows.length));
    for (const row of rows.slice(-40).reverse()) {
      const line = el('div','','netRow');
      line.append(el('span',row.status || '失败'),el('span',row.method),el('code',row.path));
      box.append(line);
    }
    if (rows.length > 40) box.append(note('仅展示最后 40 条，导出包含本组全部请求。'));
    root.append(box);
  }
  root.append(block(button('单独导出网络清单',()=>run(()=>downloadNetwork(network.rows,network.at)),'full'),
    button('移除本页网络清单',clear,'full')));
}

export function renderView(context) {
  for (const url of imageURLs.splice(0)) URL.revokeObjectURL(url);
  const { root, page, session, view } = context;
  const previous = root.querySelector('.table-box');
  const scroll = [previous?.scrollLeft || 0, previous?.scrollTop || 0];
  const expanded = root.querySelector('details')?.open;
  const opened = new Set([...root.querySelectorAll('details[open][data-action-id]')].map(node => node.dataset.actionId));
  root.replaceChildren();
  if (!page) {
    root.append(empty(session.running ? '正在整理首份快照…' : '这份档案没有可读取的快照。'));
  } else if (view === 'report' || view === 'network' || view === 'linksTrace') {
    if (view === 'linksTrace') renderTrace(context);
    else if (view === 'network') renderNetwork(context);
    else renderReport(context);
    for (const node of root.querySelectorAll('details[data-action-id]')) node.open = opened.has(node.dataset.actionId);
  }
  else if (view === 'overview') overview(context);
  else if (view === 'lists') {
    renderLists(context);
    root.querySelector('.table-box')?.scrollTo(...scroll);
    if (expanded && root.querySelector('details')) root.querySelector('details').open = true;
  } else renderEntries(context);
}
