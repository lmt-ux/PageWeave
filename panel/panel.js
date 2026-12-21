import { setupArchives } from './archives.js';
import { setupWebpages, readTask, saveTask } from './webpage.js';
import { buildTrace } from '../services/trace.js';
import { compareSnapshots } from './history.js';
import { showSite } from './sites.js';
import { accessRequest } from '../services/scope.js';
import { currentSegment, segmentDuration } from '../services/recording.js';
import { ArchiveRepository } from '../repositories/archive.js';
import { setupSelection, updateSelection } from './selection.js';
import { clock, format, button, el, options, renderView } from './views.js';
import { setupTasks, taskBusy } from '../tasks/panel.js';
import { setupProjects, refreshProjectTarget, isProjectsBusy, taskDraft } from '../projects/projects.js';

const repo = new ArchiveRepository();
const $ = id => document.getElementById(id);
const modeKey = 'pageweave-workbench-mode';
const state = {
  mode: ['capture','tasks'].includes(sessionStorage.getItem(modeKey)) ? sessionStorage.getItem(modeKey) : 'projects',
  session: null,
  page: null,
  events: [],
  view: 'overview',
  pinnedPage: null,
  projectStatus: { busy: false, targetTab: null }
};
let revision = 0;
let toastTimer;

function showError(message) {
  $('alert').textContent = message;
  $('alert').hidden = !message || state.mode !== 'capture';
}

function toast(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3400);
}

async function run(operation) {
  try { await operation(); } catch (e) { toast(e.message); }
}

async function command(type, id, tabId, extra = {}) {
  const reply = await chrome.runtime.sendMessage({ type, id, tabId, ...extra });
  if (!reply?.ok) throw new Error(reply?.error || '采集服务未响应');
  return reply.data;
}

function setChoices(select, choices, value) {
  const signature = JSON.stringify(choices);
  if (select.dataset.choices !== signature) {
    select.replaceChildren(...choices.map(([key, label]) => new Option(label, key)));
    select.dataset.choices = signature;
  }
  select.value = choices.some(([key]) => key === value) ? value : choices[0]?.[0] || '';
}

function updateTopStatus() {
  const pill = $('status');
  $('captureDot').hidden = !state.session?.windowId;
  if (state.mode==='tasks') {
    pill.classList.toggle('live',!!taskBusy());
    pill.textContent=taskBusy()?'执行中':'本地任务';
    return;
  }
  if (state.mode === 'projects') {
    const { busy, paused, targetTab } = state.projectStatus;
    pill.classList.toggle('live', (!!busy && !paused) || (!busy && targetTab?.status === 'ready'));
    pill.textContent = paused ? '已暂停' : busy ? '运行中' : targetTab?.status === 'ready' ? '当前页就绪' : 'AI 项目';
    return;
  }
  const { session, page } = state;
  pill.classList.toggle('live', !!page);
  pill.textContent = !session ? '网页分析器' : page ? '已采集' : session.running ? '读取中' : '已结束';
}

function switchWorkbenchMode(next) {
  if (taskBusy() && next!=='tasks') {toast('请先暂停正在运行的任务。');return;}
  if (next==='tasks' && isProjectsBusy()) {toast('请先结束当前项目。');return;}
  state.mode=['capture','tasks'].includes(next)?next:'projects';
  sessionStorage.setItem(modeKey, state.mode);
  const inProjects = state.mode === 'projects';
  $('openProjects').setAttribute('aria-current', String(inProjects));
  $('openCapture').setAttribute('aria-current', String(state.mode==='capture'));
  $('openTasks').setAttribute('aria-current', String(state.mode==='tasks'));
  $('projectsView').hidden = !inProjects;
  $('captureView').hidden = state.mode!=='capture';
  $('tasksView').hidden=state.mode!=='tasks';
  if (state.mode==='tasks') { $('alert').hidden=true;run(()=>taskPanel.refresh()); }
  if (inProjects) {
    $('alert').hidden = true;
    refreshProjectTarget(true);
  } else {
    showError($('alert').textContent);
  }
  updateTopStatus();
}

function switchView(view) {
  state.view = view;
  $('search').value = '';
  $('filter').value = '';
  draw();
  if (view === 'report' || view === 'network' || view === 'linksTrace') run(() => load(state.session.id));
  $('tabs').scrollIntoView({ block: 'nearest' });
}

function openPage(pageId) {
  state.pinnedPage = pageId;
  state.view = 'overview';
  $('search').value = '';
  run(() => load(state.session.id));
}

function draw() {
  const { page, session, view } = state;
  if (!session) return;
  for (const tab of $('tabs').children) tab.setAttribute('aria-current', String(tab.dataset.view === view));
  const choices = page ? options(view, page) : [];
  $('tools').hidden = !choices.length;
  $('search').hidden = view === 'lists';
  $('search').placeholder = view === 'linksTrace' ? '操作、请求或 DOM 路径' : '搜索当前分类';
  setChoices($('filter'), choices, $('filter').value);
  renderView({
    ...state, openPage, compare: id => run(() => compareSnapshots(repo, id)),
    root: $('content'), switchView, run, filter: $('filter').value, search: $('search').value
  });
}

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

function drawClock() {
  const segment = state.session && currentSegment(state.session);
  $('recordTime').textContent = duration(segment ? segmentDuration(segment) : 0);
}
setInterval(drawClock, 500);

let activeId;
const ownTab = chrome.tabs.getCurrent?.().catch(() => null);
async function isPanelTab(tab) {
  const own = await ownTab;
  return !!tab && (tab.url === chrome.runtime.getURL('panel/index.html') || (own?.id != null && own.id === tab.id));
}
let tabTicket = 0;
let targetId = null;

async function readActiveTab(follow = false) {
  const current = ++tabTicket;
  if (follow) { targetId = null; ++revision; }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (current !== tabTicket) return;
  activeId = tab?.id;
  if (!isProjectsBusy()) refreshProjectTarget(true);
  if (!follow) { if (state.session) drawTracks(state.session); return; }
  const key = 'recording:' + activeId;
  const storage = await chrome.storage.session.get([key, 'selected', 'notice']);
  if (current !== tabTicket) return;
  const linked = await isPanelTab(tab) ? storage.selected : storage[key];
  if (current !== tabTicket) return;
  const manual = state.session?.windowId && state.session.scope !== 'single' && !linked;
  const next = linked || (manual ? state.session.id : '');
  showError(storage.notice || '');
  await load(next, next !== state.session?.id);
}

function drawTracks(session) {
  $('tracking').hidden = !session.windowId;
  if (!session.windowId) return;
  const tracks = Object.values(session.tracks).filter(t => !t.closedAt && t.windowId === session.windowId);
  const current = tracks.find(t => t.tabId === activeId && !t.pendingExit);
  $('tabAlert').hidden = !!current || activeId == null;
  $('gapText').textContent = '当前标签页尚未录入。本段仍在其他页面录制。';
  $('liveTabs').replaceChildren();
  for (const track of tracks) {
    const page = session.documents.find(p => p.id === track.pageId && p.windowId === session.windowId);
    const line = el('div', '', 'live-tab' + (track === current ? ' focus' : ''));
    const host = new URL(track.origin || session.origin).host;
    const name = el('b', host + ' · ' + (page?.title || '等待首份快照'));
    name.title = name.textContent;
    line.append(el('small', track.pendingExit ? '正在确认' : page ? (track === current ? '● 当前' : '录制中') : '连接中'), name);
    $('liveTabs').append(line);
  }
}
chrome.tabs.onActivated.addListener(() => run(() => readActiveTab(true)));
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId === activeId && (change.status === 'complete' || change.url || change.title) && !isProjectsBusy()) {
    refreshProjectTarget(true);
  }
});

function updateScopeHint() {
  $('scopeHint').textContent = $('scope').checked ?
    '仅关联从录制页打开的同源标签，首次使用需授权。' :
    '只录制当前页面，离开页面后结束本段。';
}
$('scope').onchange = updateScopeHint;

function frameNote(session) {
  const saved = session.documents.reduce((n, d) => n + (d.autoCaptured || 0), 0);
  const missed = session.documents.reduce((n, d) => n + (d.frameMisses || 0), 0);
  $('frameNote').hidden = !$('autoFrames').checked;
  $('frameNote').textContent = '每次操作尝试保存可见区域，包含屏幕上的敏感信息。每秒最多 2 张。已保存 ' + saved + '，缺帧 ' + missed + '。';
}
$('autoSamples').onchange = () => run(async () => {
  const toggle = $('autoSamples');
  if (!currentSegment(state.session)) return;
  toggle.disabled = true;
  try {
    const result = await command('samples', state.session.id, null, { enabled: toggle.checked });
    toast(result?.failed ? result.failed + ' 个标签未能更新监听，请检查页面权限。' :
      toggle.checked ? '已开启后续请求的响应采样' : '已关闭自动接口响应采样');
  } catch (error) {
    toggle.checked = state.session.autoSamples !== false;
    throw error;
  } finally {
    toggle.disabled = false;
  }
});
$('autoFrames').onchange = () => run(async () => {
  const toggle = $('autoFrames');
  frameNote(state.session);
  if (!currentSegment(state.session)) return;
  toggle.disabled = true;
  try {
    await command('frames', state.session.id, null, { enabled: toggle.checked });
  } catch (error) {
    toggle.checked = !!state.session.autoFrames;
    throw error;
  } finally {
    toggle.disabled = false;
    frameNote(state.session);
  }
});

function drawRecording(session, page) {
  const active = currentSegment(session);
  const recording = !!session.windowId;
  const paused = !!active && !recording;
  const card = $('recordCard');
  card.hidden = !session.running;
  card.dataset.mode = recording ? 'recording' : paused ? 'paused' : 'idle';
  $('recordStatus').textContent = recording ? '● 录制中' : paused ? '已暂停' : '未开始录制';
  $('recordCount').textContent = (active?.actionCount || 0) + ' 次操作';
  const sampleStatus = $('sampleStatus');
  sampleStatus.hidden = !active;
  if (active) {
    const docs = session.documents.filter(doc => doc.segmentId === active.id);
    const total = field => docs.reduce((sum, doc) => sum + (doc[field] || 0), 0);
    const tracks = Object.values(session.tracks).filter(t => !t.closedAt && t.windowId === session.windowId);
    const issue = tracks.some(t => ['expired','failed','limit'].includes(t.sampleState));
    const status = paused ? '暂停中' : session.autoSamples === false ? '自动采样已关' :
      issue ? '部分监听失效或达到上限，请检查「关联」' : '自动采样中';
    sampleStatus.textContent = status + ' · 本段响应样本 ' + total('sampleCount') +
      ' 条 · DOM 变化 ' + total('changeCount') + ' 条';
    const skipped = total('skippedChanges') + total('traceSkipped');
    if (skipped) sampleStatus.textContent += ' · 已跳过 ' + skipped + ' 条';
  }
  $('scopeBox').hidden = !!active;
  showSite(session, page);
  if ($('scope').dataset.session !== session.id) {
    $('scope').checked = true;
    $('scope').dataset.session = session.id;
    updateScopeHint();
  }
  drawTracks(session);
  const switchKey = session.id + '/' + (active?.id || 'idle');
  if ($('autoFrames').dataset.key !== switchKey || (active && !$('autoFrames').disabled)) {
    $('autoFrames').checked = !!active && !!session.autoFrames;
    $('autoFrames').dataset.key = switchKey;
  }
  if ($('autoSamples').dataset.key !== switchKey || (active && !$('autoSamples').disabled)) {
    $('autoSamples').checked = session.autoSamples !== false;
    $('autoSamples').dataset.key = switchKey;
  }
  frameNote(session);
  $('segmentName').hidden = !!active;
  $('begin').hidden = !!active;
  $('begin').disabled = !page || isSwitching;
  $('begin').textContent = session.segments?.length ? '● 开始新录制' : '● 开始录制';
  $('pause').hidden = $('end').hidden = !active;
  $('pause').textContent = paused ? '继续录制' : '暂停录制';
  $('recordTools').hidden = !recording || session.scope === 'single';
  $('follow').textContent = session.follow ? '关闭自动关联' : '自动关联';
  $('follow').setAttribute('aria-pressed', String(!!session.follow));
  const count = Object.values(session.tracks || {}).filter(t => !t.closedAt && t.windowId === session.windowId).length;
  $('recordNote').textContent = recording ? active.name + ' · ' + count + ' 个标签页 · '+(active.clickCount||0)+' 次点击 · '+session.documents.filter(d=>d.segmentId===active.id).length+' 页' :
    paused ? active.name + ' · 暂停期间不计时、不记录操作' :
    '只采集页面快照。点击开始后才会记录操作。截图未经脱敏。';
  $('shot').disabled = !page || page.id !== session.pageId;
  $('shot').hidden = $('refresh').hidden = !session.running;
  $('segments').hidden = !session.segments?.length;
  $('segmentTotal').textContent = '录制记录 · ' + (session.segments?.length || 0) + ' 段';
  $('segmentList').replaceChildren();
  for (const item of session.segments || []) {
    const line = el('div', '', 'detail');
    line.append(el('span', item.name), el('span', item.actionCount + ' 次 · ' +
      (item.endedAt ? duration(segmentDuration(item)) : paused ? '已暂停' : '录制中')));
    $('segmentList').append(line);
  }
  drawClock();
}

let isSwitching = false;
async function changeRecording(type) {
  if (isSwitching) return;
  isSwitching = true;
  const buttons = [$('begin'), $('pause'), $('end')];
  buttons.forEach(btn => { btn.disabled = true; });
  const id = state.session.id;
  const scope = $('scope').checked ? 'host' : 'single';
  try {
    if (type === 'begin' && scope === 'host') {
      const granted = await chrome.permissions.request(accessRequest(state.session.origin, scope));
      if (!granted) throw new Error('未授予权限。可关闭自动关联后仅录制本页。');
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await command(type, id, tab?.id, {
      name: $('segmentName').value,
      scope,
      autoFrames: $('autoFrames').checked,
      autoSamples: $('autoSamples').checked
    });
    if (type === 'begin') $('segmentName').value = '';
    state.pinnedPage = null;
    if (targetId === id) await load(id);
    if (type === 'end') toast('本段已保存，可以继续录制下一段');
  } finally {
    isSwitching = false;
    buttons.forEach(btn => { btn.disabled = false; });
  }
}
$('begin').onclick = () => run(() => changeRecording('begin'));
$('pause').onclick = () => run(() => changeRecording(state.session.windowId ? 'pause' : 'continue'));
$('end').onclick = () => run(() => changeRecording('end'));

function drawHeader() {
  const { session, page } = state;
  $('welcome').hidden = !!session;
  $('workspace').hidden = !session;
  updateTopStatus();
  if (!session) return;
  const { documents } = session;
  $('pageLine').hidden = documents.length < 2;
  const single = session.scope === 'single';
  $('pageLabel').textContent = single ? '记录' : '页面';
  const pageOptions = documents.map((p, index) => {
    const segment = session.segments?.find(s => s.id === p.segmentId);
    const name = single ? (segment?.name || '单次快照') + ' · ' + clock(p.capturedAt) : p.title;
    return [p.id, (index + 1) + '. ' + name];
  });
  setChoices($('pages'), [['', single ? '最新记录 · 共 ' + documents.length + ' 份' : '跟随当前页 · 共 ' + documents.length + ' 页'],
    ...pageOptions], state.pinnedPage || '');
  $('host').textContent = new URL(page?.url || session.origin).host;
  $('title').textContent = page?.title || (session.running ? '正在读取页面…' : '未取得快照');
  $('time').textContent = page ? clock(page.capturedAt) : '';
  drawRecording(session, page);
  updateSelection(state);
  $('archive').disabled = !page || $('archive').dataset.busy === 'yes';
  $('reason').hidden = !session.reason;
  $('reason').textContent = session.reason;
  $('stats').replaceChildren();
  if (page) {
    for (const [view, name, number] of [
      ['dom', 'DOM 节点', page.dom.count], ['assets', '资源时序', page.assets.entries.length],
      ['lists', '列表组', page.groups.length], ['events', '全程事件', session.eventCount]
    ]) {
      const item = button('', () => switchView(view));
      item.append(el('strong', format(number)), document.createTextNode(name));
      $('stats').append(item);
    }
  }
}

async function load(id, reset = false) {
  targetId = id;
  const ticket = ++revision;
  const sessions = await repo.sessions();
  if (ticket !== revision) return;
  const session = id === '' ? null : sessions.find(s => s.id === id) || (id ? null : sessions[0]);
  const changed = session?.id !== state.session?.id;
  if (changed || reset) {
    state.pinnedPage = null;
    state.view = 'overview';
    $('search').value = '';
    $('filter').value = '';
  }
  const pageId = state.pinnedPage || session?.pageId;
  const selected = session?.documents.find(doc => doc.id === pageId);
  const sameSnapshot = pageId && state.page?.id === pageId && state.page.capturedAt === selected?.capturedAt &&
    (state.page.screenshots?.length || 0) === (selected?.imageCount || 0);
  const [page, events] = pageId ? await Promise.all([
    sameSnapshot ? state.page : repo.page(pageId), repo.events(pageId)
  ]) : [null, []];
  if (ticket !== revision) return;
  let recent = {};
  if (state.view === 'linksTrace' && page && selected) {
    const stamp = [pageId, selected.capturedAt, selected.eventCount, selected.changeCount, selected.traceCount,
      selected.traceSkipped, selected.networkSavedAt, selected.skippedChanges, session.logLimited].join('/');
    if (state.recent?.stamp === stamp) recent = state.recent;
    else {
      const data = await repo.traceData(pageId);
      if (ticket !== revision) return;
      recent = { stamp, trace: buildTrace(session, selected, page, data.events, data.stream) };
    }
  }
  if (state.view === 'network' && pageId) {
    const [network] = await repo.recent(pageId, 'network', 1);
    recent = {
      network, clear: () => run(async () => {
        if (!confirm('从本页档案移除网络清单？开发者工具中的监听记录会保留。')) return;
        await command('removeNetwork', session.id, null, { pageId });
        await load(session.id);
      })
    };
  }
  if (state.view === 'report' && pageId) {
    const [frames, batches, versions] = await Promise.all([
      repo.recent(pageId, 'frame', 8), repo.recent(pageId, 'changes', 3), repo.recent(pageId, 'revision', 6)
    ]);
    recent = { frames, changes: batches.flatMap(b => b.changes.slice(-15).reverse()).slice(0, 15), versions };
  }
  if (ticket !== revision) return;
  const traceUnchanged = state.view === 'linksTrace' && state.recent === recent;
  if (changed) { $('task').value = readTask(session?.id); $('segmentName').value = ''; }
  Object.assign(state, { session, page, events, recent });
  archives.update(sessions, session);
  drawHeader();
  if (!traceUnchanged && (!sameSnapshot || reset || ['events', 'overview', 'report', 'network', 'linksTrace'].includes(state.view))) draw();
}

$('tabs').onclick = event => {
  const view = event.target.closest('button')?.dataset.view;
  if (view) switchView(view);
};
$('search').oninput = draw;
$('filter').onchange = () => { $('search').value = ''; draw(); };
$('pages').onchange = () => {
  state.pinnedPage = $('pages').value || null;
  run(() => load(state.session.id));
};
$('restart').onclick = () => run(async () => {
  if (currentSegment(state.session) && !confirm('重新采集将保存并结束当前录制，另建一份页面档案。继续吗？')) return;
  const previousId = state.session.id;
  const task = $('task').value;
  const restart = $('restart');
  restart.disabled = true;
  restart.setAttribute('aria-busy', 'true');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('请先打开需要采集的网页');
    const next = await command('restart', previousId, tab.id);
    if (!next?.running) throw new Error(next?.reason || '无法重新采集，请点击工具栏图标');
    await load(next.id, true);
    saveTask(next.id, task);
    if (state.session?.id === next.id) $('task').value = task;
    toast('已重新采集页面。行为录制未开启。');
  } finally {
    restart.disabled = false;
    restart.removeAttribute('aria-busy');
  }
});
$('follow').onclick = () => run(async () => {
  const session = state.session;
  const enabled = !session.follow;
  const scope = enabled ? (['family', 'branch'].includes(session.scope) ? session.scope : 'host') : 'manual';
  if (enabled && !await chrome.permissions.request(accessRequest(session.origin, scope))) {
    throw new Error('未获权限，请手动加入');
  }
  await command('follow', session.id, null, { scope });
  toast(enabled ? '已开启自动关联' : '已关闭新标签自动关联，已加入页面继续录制');
});
$('attach').onclick = () => run(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await command('attachCurrent', state.session.id, tab?.id);
  state.pinnedPage = null;
  await readActiveTab();
});
$('join').onclick = () => run(async () => {
  await command('joinNext', state.session.id);
  toast('两分钟内在范围内的另一标签页点击 PageWeave 图标，即可加入这份档案');
});
$('shot').onclick = () => run(async () => {
  const { session, page } = state;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('请打开录制中的网页');
  await command('screenshot', session.id, tab.id, { pageId: page.id });
  toast('截图已保存，可在「报告」中预览');
});
$('refresh').onclick = () => run(async () => {
  state.pinnedPage = null;
  await command('refresh', state.session.id);
  toast('已请求更新最新页');
});

const archives = setupArchives({
  open(id) {
    showError('');
    run(() => load(id, true));
  },
  async remove(id) {
    await command('remove', id);
    saveTask(id, '');
  },
  async refresh() {
    if (state.session) await load(state.session.id);
    else await readActiveTab(true);
  }
});

setupSelection(state, repo, run, toast);
setupWebpages({ command, load, state, toast });
setupProjects({
  onStatus: info => {
    state.projectStatus = info;
    updateTopStatus();
  },
  toast
});

const taskPanel=setupTasks({taskDraft,go:switchWorkbenchMode,toast,status:updateTopStatus});
$('openTasks').onclick=()=>switchWorkbenchMode('tasks');
$('openProjects').onclick = () => switchWorkbenchMode('projects');
$('openCapture').onclick = () => switchWorkbenchMode('capture');
switchWorkbenchMode(state.mode);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session') return;
  if (changes.actionAuthorized && !isProjectsBusy()) {
    refreshProjectTarget(true);
  }
  const binding = changes['recording:' + activeId];
  if (binding && (binding.newValue || state.session?.id === binding.oldValue)) {
    run(() => readActiveTab(true));
    return;
  }
  const update = changes.update?.newValue;
  if (!update) return;
  if (update.focus) {
    if (!isProjectsBusy()) refreshProjectTarget(true);
    showError(update.error);
    run(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const key = 'recording:' + tab?.id;
      const bound = await isPanelTab(tab) ? update.id : (await chrome.storage.session.get(key))[key];
      if (bound === update.id || (!update.id && !bound)) {
        activeId = tab?.id;
        await load(bound || '', bound !== state.session?.id);
      }
    });
  } else if (targetId && targetId === update.id) run(() => load(update.id));
  else if (!state.session) run(() => readActiveTab(true));
});
run(() => readActiveTab(true));
