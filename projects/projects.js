import {
  getAllProjects,
  loadCustomSpecs,
  removeCustomProjectSpec,
  scanPluginDirectory,
  tryDeleteDiscoveredJsFile
} from './customProjects.js';
import {
  inspectActiveTab,
  executeProject,
  togglePauseActiveProject,
  stopActiveProject,
  isProjectRunning,
  isProjectPaused
} from './runner.js';
import { initResultsUI, showResult, projectMessage, getSelectionSnapshot } from './results.js';
import { setupProjectDialogs } from './dialogs.js';
import { download } from '../exporters/download.js';

const $ = id => document.getElementById(id);
const optKey = id => 'pageweave-project-opts:' + id;
const removedStorageKey = 'pageweave-removed-projects';

let selected = null;
let importingNotes = false;
let dialogs = null;
let targetTab = { tabId: null, status: 'none', title: '正在读取当前网页…', url: '', host: '' };
let busy = false;
let paused = false;
let lastProgress = '';
let onStatusChange = null;
let notifyToast = null;
const cachedResults = new Map();
const removedIds = new Set();

async function loadRemovedIds() {
  removedIds.clear();
  try {
    if (chrome.storage?.local) {
      const data = await chrome.storage.local.get(removedStorageKey);
      const list = data?.[removedStorageKey];
      if (Array.isArray(list)) {
        for (const id of list) if (typeof id === 'string') removedIds.add(id);
        return;
      }
    }
  } catch { /* Fallback to localStorage */ }
  try {
    const list = JSON.parse(localStorage.getItem(removedStorageKey) || '[]');
    if (Array.isArray(list)) for (const id of list) if (typeof id === 'string') removedIds.add(id);
  } catch { /* ignore */ }
}

async function saveRemovedIds() {
  const list = [...removedIds];
  try { localStorage.setItem(removedStorageKey, JSON.stringify(list)); } catch { /* ignore */ }
  try {
    if (chrome.storage?.local) await chrome.storage.local.set({ [removedStorageKey]: list });
  } catch { /* ignore */ }
}

function activeCatalog() {
  return getAllProjects().filter(item => item.custom || !removedIds.has(item.id));
}

function removedCatalog() {
  return getAllProjects().filter(item => !item.custom && removedIds.has(item.id));
}

function updateProjectCount() {
  $('totalProjects').textContent = String(activeCatalog().length);
}

function pluginFileName(project) {
  if (project?.fileName) return 'projects/plugins/' + project.fileName;
  const raw = project?.moduleURL || '';
  const name = raw.split('/').pop()?.split('?')[0];
  return name ? 'projects/plugins/' + name : 'projects/plugins/' + project.id + '.js';
}

function effectiveOptions(project) {
  const base = [...(project.options || [])];
  if (project.networkTap && !base.some(o => o.key === 'reloadFirst')) {
    base.unshift({
      key: 'reloadFirst',
      label: '重刷页面以捕获首屏接口（含第 1 页）',
      type: 'boolean',
      default: false
    });
  }
  return base;
}

function iconNode(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  const id = 'pw-icon-' + (name || 'folder');
  use.setAttribute('href', '#' + (document.getElementById(id) ? id : 'pw-icon-folder'));
  svg.append(use);
  return svg;
}

function readOptions(project) {
  const specs = effectiveOptions(project);
  const defaults = {};
  for (const opt of specs) defaults[opt.key] = opt.default;
  try {
    const saved = JSON.parse(localStorage.getItem(optKey(project.id)) || '{}');
    for (const opt of specs) {
      if (Object.hasOwn(saved, opt.key)) defaults[opt.key] = saved[opt.key];
    }
  } catch { /* Ignore malformed localStorage entry. */ }
  return defaults;
}

function writeOption(project, key, value) {
  const next = { ...readOptions(project), [key]: value };
  localStorage.setItem(optKey(project.id), JSON.stringify(next));
}

function matchesCurrent(project) {
  if (targetTab.status !== 'ready' || !targetTab.fullUrl) return null;
  try { return !!project.matches(targetTab.fullUrl); }
  catch { return false; }
}

// Filled search keywords mean an in-site search from any page, so they also
// decide whether the run entry is usable when the open tab does not match.
function searchReady(project) {
  return !!project?.searchScope && /[^,，、\s;；|]/.test(readOptions(project).searchWords||'');
}

function renderTargetBar() {
  $('targetTitle').textContent = targetTab.title || '未打开网页';
  if (targetTab.status === 'ready') {
    $('targetUrl').textContent = targetTab.url;
  } else if (targetTab.status === 'unauthorized') {
    $('targetUrl').textContent = '点击「运行」或浏览器工具栏 PageWeave 图标即可授权当前网页';
  } else if (targetTab.status === 'restricted') {
    $('targetUrl').textContent = '请切换到普通 HTTP / HTTPS 网站标签页';
  } else {
    $('targetUrl').textContent = '未检测到可运行的网页标签';
  }
  onStatusChange?.({ busy, paused, targetTab });
}

async function confirmDelete(project) {
  cachedResults.delete(project.id);
  try { localStorage.removeItem(optKey(project.id)); } catch { /* ignore */ }
  if (project.custom) {
    await removeCustomProjectSpec(project.id);
    notifyToast?.('已永久删除专属项目「' + project.name + '」');
  } else {
    const deletedFromDisk = await tryDeleteDiscoveredJsFile(project);
    if (!deletedFromDisk) {
      removedIds.add(project.id);
      await saveRemovedIds();
    } else {
      notifyToast?.('已从 plugins 目录移除 ' + project.fileName);
    }
  }
  if (selected?.id === project.id) selected = null;
  updateProjectCount();
  renderSelectedProject();
}

async function restoreProject(projectId) {
  if (projectId === '*') removedIds.clear();
  else removedIds.delete(projectId);
  await saveRemovedIds();
  updateProjectCount();
  renderProjectList();
}

function renderRemovedBox() {
  const removed = removedCatalog();
  const box = $('removedProjectsBox');
  box.hidden = !removed.length;
  if (!removed.length) return;

  $('removedProjectsSummary').textContent = '已隐藏 ' + removed.length + ' 个内置/注册项目（可恢复）';
  const list = $('removedProjectsList');
  list.replaceChildren();
  for (const item of removed) {
    const row = document.createElement('div');
    row.className = 'pw-removed-item';
    const label = document.createElement('span');
    label.textContent = item.name + '（' + pluginFileName(item) + '）';
    label.title = label.textContent;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '恢复';
    btn.disabled = busy;
    btn.onclick = () => restoreProject(item.id);
    row.append(label, btn);
    list.append(row);
  }
}

function renderProjectList() {
  updateProjectCount();
  const container = $('projectCards');
  container.replaceChildren();
  const visible = activeCatalog();

  if (!visible.length) {
    const empty = document.createElement('div');
    empty.className = 'pw-empty-list';
    const title = document.createElement('b');
    title.textContent = '当前工作台暂无 AI 项目';
    const note = document.createElement('span');
    note.textContent = removedIds.size ?
      '可点击上方「导入插件」、展开下方「已隐藏项目」恢复，或用「网页分析器」导出资料给 AI。' :
      '点击「导入插件」或切换到「网页分析器」导出页面资料给 AI 编写插件模块。';
    empty.append(title, note);
    container.append(empty);
    renderRemovedBox();
    return;
  }

  const sorted = [...visible].sort((a, b) => {
    const score = p => {
      const m = matchesCurrent(p);
      if (m === false) return searchReady(p) ? 1 : 0;
      if (m === true && (p.custom || p.origins?.length)) return 3;
      if (m === true) return 2;
      return 1;
    };
    return score(b) - score(a);
  });

  for (const item of sorted) {
    const matched = matchesCurrent(item);
    const card = document.createElement('article');
    card.className = 'pw-project-card' + (matched === true ? ' matched' : '');
    card.dataset.key = item.id;

    const top = document.createElement('div');
    top.className = 'pw-card-top';
    const iconWrap = document.createElement('div');
    iconWrap.className = 'pw-card-icon';
    iconWrap.append(iconNode(item.icon));

    const meta = document.createElement('div');
    meta.className = 'pw-card-meta';
    const titleLine = document.createElement('div');
    titleLine.className = 'pw-card-title';
    const title = document.createElement('strong');
    title.textContent = item.name;
    const badge = document.createElement('span');
    badge.className = 'pw-match-pill' + (matched === true ? ' ok' : matched === false ? ' mismatch' : '');
    badge.textContent = matched === true ? '当前页可用' : item.site;
    titleLine.append(title, badge);

    const sub = document.createElement('small');
    const tagText = item.badgeLabel || (item.autoDiscovered ? '自动发现' : '');
    sub.textContent = [tagText, item.site, 'v' + item.version].filter(Boolean).join(' · ');
    meta.append(titleLine, sub);
    top.append(iconWrap, meta);

    const desc = document.createElement('p');
    desc.className = 'pw-card-desc';
    desc.textContent = item.description;

    const actions = document.createElement('div');
    actions.className = 'pw-card-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.textContent = '配置与查看';
    openBtn.disabled = busy;
    openBtn.onclick = () => openProject(item, false);

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'primary';
    runBtn.disabled = busy || ((targetTab.status === 'restricted' || matched === false) && !searchReady(item));
    runBtn.append(iconNode('run'), document.createTextNode('运行插件'));
    runBtn.onclick = () => openProject(item, true);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'pw-del-btn';
    delBtn.title = '删除「' + item.name + '」';
    delBtn.setAttribute('aria-label', '删除「' + item.name + '」');
    delBtn.disabled = busy;
    delBtn.append(iconNode('trash'));
    delBtn.onclick = () => dialogs?.askDeleteProject(item);

    actions.append(openBtn, runBtn, delBtn);
    card.append(top, desc, actions);
    container.append(card);
  }
  renderRemovedBox();
}

function renderOptions(project) {
  const box = $('projectOptions');
  box.dataset.project=project.id;
  box.replaceChildren();
  const specs = effectiveOptions(project);
  box.hidden = !specs.length;
  if (!specs.length) return;

  const values = readOptions(project);
  for (const spec of specs) {
    if (spec.type === 'boolean') {
      const label = document.createElement('label');
      label.className = 'frameToggle pw-opt-toggle';
      const span = document.createElement('span');
      span.textContent = spec.label;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('role', 'switch');
      input.checked = !!values[spec.key];
      input.disabled = busy;
      input.onchange = () => writeOption(project, spec.key, input.checked);
      label.append(span, input);
      box.append(label);
    } else if (spec.type === 'select') {
      const row = document.createElement('div');
      row.className = 'pw-opt-row';
      const label = document.createElement('label');
      const selectId = 'pw-opt-' + spec.key;
      label.htmlFor = selectId;
      label.textContent = spec.label;
      const select = document.createElement('select');
      select.id = selectId;
      select.disabled = busy;
      for (const [val, text] of spec.choices || []) {
        select.append(new Option(text, val));
      }
      select.value = String(values[spec.key] ?? spec.default ?? '');
      select.onchange = () => writeOption(project, spec.key, select.value);
      row.append(label, select);
      box.append(row);
    } else if (spec.type === 'text') {
      const row = document.createElement('div');
      row.className = 'pw-opt-text';
      const label = document.createElement('label');
      const inputId = 'pw-opt-' + spec.key;
      label.htmlFor = inputId;
      label.textContent = spec.label;
      const input = document.createElement('input');
      input.id = inputId;
      input.type = 'text';
      if (spec.numeric) {
        input.inputMode='numeric';
        row.classList.add('pw-opt-numeric');
      }
      input.maxLength = spec.key==='searchWords'?1620:160;
      input.placeholder = spec.placeholder || '';
      input.value = String(values[spec.key] ?? spec.default ?? '');
      input.disabled = busy;
      input.oninput = () => {
        writeOption(project, spec.key, input.value);
        if (spec.key === 'searchWords') updateDetailControls();
      };
      row.append(label, input);
      box.append(row);
    }
  }
}

function updateSaveAsProjectButton(snap = getSelectionSnapshot()) {
  const btn = $('saveAsProject');
  const canSave = !busy && selected?.id === 'universal-api-tap' && snap.hasRows;
  btn.hidden = !canSave;
}

function renderLivePreview(info) {
  const box = $('liveTapPreview');
  if (!busy || !info || !info.count) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $('liveTapCount').textContent = '实时已捕获 ' + info.count + ' 批接口 JSON';
  const list = $('liveTapList');
  list.replaceChildren();
  for (const text of info.samples || []) {
    const li = document.createElement('li');
    li.textContent = text;
    list.append(li);
  }
}

function updateDetailControls() {
  if (!selected) return;
  const matched = matchesCurrent(selected);
  const canSearch = searchReady(selected);
  const matchEl = $('projectMatchState');
  if (targetTab.status === 'restricted') {
    matchEl.className = canSearch?'pw-match-banner ok':'pw-match-banner warn';
    matchEl.textContent = canSearch?'将打开新的站内搜索标签页。':'当前为浏览器内部页面，请先切换到目标网站（' + selected.site + '）';
  } else if (matched === false) {
    matchEl.className = 'pw-match-banner' + (canSearch ? ' ok' : ' warn');
    matchEl.textContent = canSearch ?
      '已填写站内搜索词 · 运行将自动打开' + selected.searchScope.site + '搜索结果（无需先打开该网站）' :
      '当前网页与插件适用范围（' + selected.site + '）不匹配，请切换到对应页面' + (selected.searchScope ? '，或填写站内搜索词' : '');
  } else if (matched === true) {
    matchEl.className = 'pw-match-banner ok';
    matchEl.textContent = canSearch ?
      '将打开独立搜索标签，按填写顺序查找帖子' :
      (selected.pageHint?.(targetTab.fullUrl,targetTab.title) ||
      '✓ 当前网页可直接运行（' + (targetTab.host || selected.site) + '）');
  } else {
    matchEl.className = 'pw-match-banner';
    matchEl.textContent = '适用范围：' + selected.site + ' · 点击运行将在当前标签页直接执行';
  }

  $('noteImportBox').hidden=selected.id!=='xhs-comments';
  $('noteImport').disabled=busy;
  $('backToProjects').disabled = busy;
  $('viewCode').hidden = !!selected.custom;
  $('viewCode').disabled = busy || !selected.moduleURL;
  $('exportProjectConfig').hidden = !selected.custom;
  $('exportProjectConfig').disabled = busy;
  $('deleteCurrentProject').disabled = busy;
  $('makeTask').hidden=busy || !selected.taskSupport;
  $('executeProject').hidden = busy;
  $('executeProject').disabled = busy || ((targetTab.status === 'restricted' || matched === false) && !canSearch);
  $('executeProject').lastChild.textContent=canSearch?'搜索并运行':'运行插件';

  const pauseBtn = $('pauseProject');
  pauseBtn.hidden = !busy || importingNotes;
  pauseBtn.classList.toggle('primary', paused);
  $('pauseLabel').textContent = paused ? '继续运行' : '暂停';

  $('stopProject').hidden = !busy || importingNotes;
  const progressBox = $('projectProgressBox');
  progressBox.hidden = !busy || importingNotes;
  progressBox.classList.toggle('paused', paused);
  $('projectProgressText').textContent = paused ?
    ('已暂停 · ' + (lastProgress || '可点击「继续运行」恢复，或点「结束」输出已采数据')) :
    (lastProgress || '正在执行…');
  if (!busy) $('liveTapPreview').hidden = true;

  for (const input of $('projectOptions').querySelectorAll('input,select')) input.disabled = busy;
  updateSaveAsProjectButton();
}

function resultContext(project) {
  if (!project?.contextKey) return '';
  try {
    const words = project.prepareOptions?.(readOptions(project))?.searchWords || [];
    if (words.length) return 'search:' + words.join('|');
  } catch { /* Fall back to page context when options are mid-edit. */ }
  if (!targetTab.fullUrl) return null;
  try { return targetTab.tabId+'|'+project.contextKey(targetTab.fullUrl,targetTab.title); }
  catch { return null; }
}

function sameResultContext(project, prior) {
  if (!prior) return false;
  if (String(prior.context || '').startsWith('search:')) return prior.context === resultContext(project);
  return (!targetTab.url || prior.url === targetTab.url) && prior.context === resultContext(project);
}

function renderSelectedProject() {
  if (selected && !selected.custom && removedIds.has(selected.id)) selected = null;
  if (!selected) {
    $('projectListScreen').hidden = false;
    $('projectRunScreen').hidden = true;
    renderProjectList();
    return;
  }
  $('projectListScreen').hidden = true;
  $('projectRunScreen').hidden = false;
  $('projectName').textContent = selected.name;
  $('projectBadge').textContent = selected.badgeLabel || 'AI 编写';
  $('projectVersion').textContent = 'v' + selected.version;
  $('projectSite').textContent = selected.site;
  $('projectDescription').textContent = selected.description;
  $('projectHint').textContent = selected.hint || '';
  renderOptions(selected);
  const prior = cachedResults.get(selected.id);
  if (prior && (prior.result.imported || sameResultContext(selected, prior))) {
    showResult(selected, prior.result);
  } else {
    showResult(selected, null);
  }
  updateDetailControls();
}

function openProject(project, autoRun = false) {
  selected = project;
  renderSelectedProject();
  if (autoRun) runSelectedProject();
}

async function runSelectedProject() {
  if (busy || !selected) return;
  const currentProject = selected;
  if (currentProject.resetBeforeRun) {
    if (currentProject.id==='xhs-comments') $('noteImportState').textContent='浏览已采帖子和评论';
    cachedResults.delete(currentProject.id);
    showResult(currentProject,null);
  }
  busy = true;
  paused = false;
  lastProgress = '正在准备运行环境…';
  renderLivePreview(null);
  onStatusChange?.({ busy, paused, targetTab });
  projectMessage('');
  updateDetailControls();
  if (currentProject.resetBeforeRun) $('projectProgressBox').scrollIntoView({block:'nearest'});

  try {
    const opts = readOptions(currentProject);
    const result = await executeProject(currentProject, opts, {
      onProgress: text => {
        lastProgress = text;
        if (!isProjectPaused()) $('projectProgressText').textContent = text;
      },
      onLiveTap: info => renderLivePreview(info)
    });
    await refreshProjectTarget(false);
    cachedResults.set(currentProject.id, { url: result.page?.url || targetTab.url, context:resultContext(currentProject), result });
    if (selected === currentProject) showResult(currentProject, result);
  } catch (error) {
    if (selected === currentProject) {
      projectMessage(error.message || '插件运行失败，请确认目标网页已加载。');
    }
  } finally {
    busy = false;
    paused = false;
    lastProgress = '';
    renderLivePreview(null);
    onStatusChange?.({ busy, paused, targetTab });
    if (selected) updateDetailControls();
    else renderProjectList();
    if (selected===currentProject && currentProject.resetBeforeRun) {
      $('projectMetrics').closest('.pw-data-card')?.scrollIntoView({block:'start'});
    }
  }
}

export async function refreshProjectTarget(rerender = true) {
  targetTab = await inspectActiveTab();
  renderTargetBar();
  if (!rerender) return targetTab;
  if (selected) {
    if (!isProjectRunning()) {
      const prior = cachedResults.get(selected.id);
      if (prior && !prior.result.imported && !sameResultContext(selected, prior)) {
        showResult(selected, null);
      } else if (prior && !prior.result.imported && selected.id==='xhs-comments' && !$('noteFeed').shadowRoot?.childElementCount) {
        showResult(selected,prior.result);
      }
      updateDetailControls();
    }
  } else {
    renderProjectList();
  }
  return targetTab;
}

export function taskDraft() {
  if (busy || !selected?.taskSupport) throw new Error('请先选择支持任务的项目。');
  const options=readOptions(selected);
  const prepared=selected.prepareOptions?.(options)||options;
  // Keywords typed in the run entry prefill the task queue; the dialog can edit them.
  const searchWords=Array.isArray(prepared.searchWords)?prepared.searchWords:[];
  return {project:selected,options,searchWords};
}
export function isProjectsBusy() {
  return busy;
}

export function setupProjects({ onStatus, toast } = {}) {
  onStatusChange = onStatus;
  notifyToast = toast;
  $('noteImport').onclick = () => $('noteFiles').click();
  $('noteFiles').onchange = async () => {
    const picker = $('noteFiles');
    if (!picker.files.length || busy || selected?.id !== 'xhs-comments') return;
    const project = selected;
    const files = [...picker.files];
    picker.value = '';
    importingNotes = busy = true;
    $('noteImportState').textContent = '正在本地读取…';
    updateDetailControls();
    try {
      const { readFolder } = await import('./notes/importer.js');
      const result = await readFolder(files);
      cachedResults.set(project.id, { result });
      $('noteImportState').textContent = result.label;
      if (selected === project) showResult(project, result);
    } catch (e) {
      $('noteImportState').textContent = e.message || '导入失败';
    } finally {
      importingNotes = busy = false;
      updateDetailControls();
    }
    if (selected === project && cachedResults.get(project.id)?.result.imported) {
      $('noteFeed').scrollIntoView({ block: 'start' });
    }
  };
  initResultsUI({
    onStateChange: snap => updateSaveAsProjectButton(snap),
    notify: toast
  });
  dialogs = setupProjectDialogs({
    getSelected: () => selected,
    getTargetTab: () => targetTab,
    isBusy: () => busy,
    readOptions,
    pluginFileName,
    onDeleteConfirmed: target => confirmDelete(target),
    onProjectCreated: created => {
      updateProjectCount();
      openProject(created, false);
    },
    onPluginWritten: async created => {
      removedIds.delete(created.id);
      await saveRemovedIds();
    },
    onMessage: message => projectMessage(message),
    notify: toast
  });

  $('rescanPlugins').onclick = async () => {
    $('rescanPlugins').disabled = true;
    try {
      const count = await scanPluginDirectory();
      renderProjectList();
      notifyToast?.(count ? '发现并加载了 ' + count + ' 个本地插件模块' : '已扫描 projects/plugins 目录，当前列表已是最新');
    } finally {
      $('rescanPlugins').disabled = false;
    }
  };

  $('exportProjectConfig').onclick = () => {
    if (!selected?.rawSpec) return;
    download(
      'PageWeave-plugin-' + selected.id + '.json',
      JSON.stringify(selected.rawSpec, null, 2),
      'application/json;charset=utf-8'
    );
  };

  $('refreshTarget').onclick = () => refreshProjectTarget(true);
  $('backToProjects').onclick = () => {
    if (busy) return;
    selected = null;
    renderSelectedProject();
  };
  $('deleteCurrentProject').onclick = () => {
    if (selected) dialogs?.askDeleteProject(selected);
  };
  $('executeProject').onclick = () => runSelectedProject();
  $('pauseProject').onclick = async () => {
    if (!busy) return;
    $('pauseProject').disabled = true;
    try {
      paused = await togglePauseActiveProject();
      onStatusChange?.({ busy, paused, targetTab });
      updateDetailControls();
    } finally {
      $('pauseProject').disabled = false;
    }
  };
  $('stopProject').onclick = () => {
    $('stopProject').disabled = true;
    stopActiveProject().finally(() => {
      $('stopProject').disabled = false;
    });
  };

  Promise.all([loadRemovedIds(), loadCustomSpecs(), scanPluginDirectory()]).then(() => {
    renderSelectedProject();
    refreshProjectTarget(true);
  });
}
