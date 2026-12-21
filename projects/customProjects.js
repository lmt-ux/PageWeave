import { catalog as builtinCatalog } from './catalog.js';
import { apiStream, extractApiStream } from './plugins/apiStream.js';
import { siteScope } from '../services/scope.js';

const CUSTOM_STORAGE_KEY = 'pageweave-custom-projects';
const DIR_DB_NAME = 'pageweave-fs-handles';
const DIR_STORE = 'handles';

const discoveredModules = new Map();
let customSpecs = [];

// Self-contained DOM rule collector for declarative dom-rule custom plugins.
async function collectDomRule(options = {}) {
  const { dom, automation } = globalThis.PageWeave;
  const rule = options?.__domRule || {};
  const rowSel = String(rule.rowSelector || 'article, tr, li');
  const fields = Array.isArray(rule.fields) ? rule.fields : [];
  const items = [];
  const seen = new Set();

  function grab() {
    let nodes;
    try { nodes = document.querySelectorAll(rowSel); }
    catch { return 0; }
    let added = 0;
    for (const el of nodes) {
      if (items.length >= 2000) break;
      if (dom && !dom.allowed(el)) continue;
      const row = {};
      let nonEmpty = 0;
      for (const f of fields) {
        if (!f?.name) continue;
        let target = el;
        if (f.selector) {
          try { target = el.querySelector(f.selector); } catch { target = null; }
        }
        let val = '';
        if (target) {
          if (f.attr === 'href' || f.attr === 'src') {
            val = dom ? dom.url(target.getAttribute(f.attr) || target[f.attr] || '') : (target.getAttribute(f.attr) || '');
          } else if (f.attr) {
            val = String(target.getAttribute(f.attr) || '').trim().slice(0, 2000);
          } else {
            val = dom ? dom.text(target, 1500) : String(target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
          }
        }
        row[f.name] = val;
        if (val) nonEmpty++;
      }
      if (!fields.length) {
        row['内容'] = dom ? dom.text(el, 1000) : String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
        row['链接'] = dom ? dom.url(el.querySelector('a[href]')?.href || '') : '';
        if (row['内容']) nonEmpty++;
      }
      if (!nonEmpty) continue;
      const sig = JSON.stringify(row);
      if (seen.has(sig)) continue;
      seen.add(sig);
      row['元素Path'] = dom ? dom.selector(el) : rowSel;
      items.push(row);
      added++;
    }
    return added;
  }

  grab();
  const mode = options?.driveMode || 'scroll';
  const maxRounds = Math.max(1, Math.min(Number(options?.maxRounds) || 10, 80));
  if (automation && mode === 'paginate') {
    for (let r = 1; r <= maxRounds && (await automation.checkpoint()); r++) {
      automation.progress('正在自动翻页提取 · 已采集 ' + items.length + ' 条（第 ' + r + '/' + maxRounds + ' 页）…');
      if (!(await automation.clickNextPage({ pause: 650 }))) break;
      grab();
    }
  } else if (automation && mode === 'scroll') {
    let idle = 0;
    for (let r = 1; r <= maxRounds && (await automation.checkpoint()); r++) {
      automation.progress('正在滚动提取 · 已采集 ' + items.length + ' 条（第 ' + r + '/' + maxRounds + ' 轮）…');
      const step = await automation.scrollStep({ pause: 650, autoContainer: true });
      const added = grab();
      if (!added && !step.moved && ++idle >= 2) break;
      if (added) idle = 0;
    }
  }
  return { items };
}

function hydrateSpec(spec) {
  const host = spec.host || (spec.origin ? new URL(spec.origin).hostname : '');
  const origins = spec.origin ? [siteScope(spec.origin).exact] : [];
  const matchHost = url => {
    if (!host) return /^https?:\/\//i.test(url);
    try {
      const h = new URL(url).hostname.toLowerCase();
      const target = host.toLowerCase();
      return h === target || h.endsWith('.' + target);
    } catch { return false; }
  };

  if (spec.kind === 'dom-rule') {
    const cols = (spec.fields || []).map(f => f.name).filter(Boolean);
    const previewCols = (spec.columns?.length ? spec.columns : cols.length ? cols : ['内容', '链接']).slice(0, 6);
    return {
      id: spec.id,
      custom: true,
      rawSpec: spec,
      badgeLabel: '自定义规则',
      name: spec.name || (host ? host + ' 提取' : '自定义 DOM 提取'),
      site: host ? host + ' · 专属规则' : '通用 · 自定义规则',
      version: spec.version || '1.0.0',
      icon: 'list',
      origins,
      description: spec.description || ('按选择器 ' + spec.rowSelector + ' 自动提取并跨页去重。'),
      hint: '由配置规则驱动，可导出 JSON 分享或直接删除。',
      options: [
        {
          key: 'driveMode', label: '翻页/加载方式', type: 'select', default: spec.driveMode || 'scroll',
          choices: [['none', '仅提取当前屏'], ['scroll', '自动向下滚动'], ['paginate', '自动点击下一页']]
        },
        {
          key: 'maxRounds', label: '最大轮数', type: 'select', default: String(spec.maxRounds || '10'),
          choices: [['5', '5 轮'], ['10', '10 轮'], ['25', '25 轮'], ['50', '50 轮']]
        }
      ],
      columns: previewCols,
      selectedColumns: spec.selectedColumns || null,
      filter: previewCols[0] || '内容',
      matches: matchHost,
      collect: collectDomRule,
      prepareOptions: opts => ({ ...opts, __domRule: { rowSelector: spec.rowSelector, fields: spec.fields } }),
      extract: page => {
        const rows = (page.items || []).map((r, idx) => ({ '序号': idx + 1, ...r, '网页标题': page.title, '网页地址': page.url }));
        return {
          rows,
          metrics: [['已提取', rows.length]],
          notices: rows.length ? [] : ['未匹配到选择器 ' + spec.rowSelector + ' 对应的元素。']
        };
      }
    };
  }

  // Default: 'api-rule' (saved from universal-api-tap or imported JSON)
  const pathname = spec.pathname || '';
  const groupMatch = spec.groupName || '';
  const chosenCols = Array.isArray(spec.selectedColumns) && spec.selectedColumns.length ? spec.selectedColumns : null;
  const previewCols = (chosenCols || ['主键ID', '标题/名称', '内容摘要', '状态/数值']).slice(0, 5);

  return {
    id: spec.id,
    custom: true,
    rawSpec: spec,
    badgeLabel: '专属项目',
    name: spec.name || (host + ' 接口采集'),
    site: host ? host + ' · 专属接口' : '通用 · 接口项目',
    version: spec.version || '1.0.0',
    icon: 'bolt',
    origins,
    networkTap: {
      all: !pathname,
      urlIncludes: pathname ? [pathname] : [],
      methods: ['GET', 'POST'],
      allowJsonp: true,
      maxPackets: 500
    },
    description: spec.description || ('锁定接口 ' + (groupMatch || pathname || 'JSON 列表') + ' 自动收割并去重。'),
    hint: '已锁定目标接口分组与字段列。开启「重刷页面以捕获首屏接口」可从第 1 页首包完整采集。',
    options: [
      { key: 'reloadFirst', label: '重刷页面以捕获首屏接口（含第 1 页）', type: 'boolean', default: !!spec.reloadFirst },
      {
        key: 'driveMode', label: '触发方式', type: 'select', default: spec.driveMode || 'scroll',
        choices: [
          ['scroll', '自动滚动（含内层虚拟列表）'],
          ['paginate', '自动点击「下一页 / 加载更多」'],
          ['manual', '手动操作网页（后台静默收割）']
        ]
      },
      {
        key: 'maxRounds', label: '最大自动轮数', type: 'select', default: String(spec.maxRounds || '12'),
        choices: [['5', '5 轮'], ['12', '12 轮'], ['30', '30 轮'], ['80', '80 轮']]
      }
    ],
    columns: previewCols,
    selectedColumns: chosenCols,
    filter: previewCols[0] || '主键ID',
    matches: matchHost,
    collect: apiStream.collect,
    extract: page => {
      const base = extractApiStream(page);
      let rows = base.rows;
      if (groupMatch) {
        const exact = rows.filter(r => r['接口分组'] === groupMatch);
        if (exact.length || !pathname) rows = exact;
      }
      if (chosenCols) {
        rows = rows.map(row => {
          const picked = {};
          for (const col of chosenCols) picked[col] = Object.hasOwn(row, col) ? row[col] : '';
          return picked;
        });
      }
      return {
        rows,
        metrics: [['去重记录', rows.length], ['捕获响应批', page.tapCount || 0]],
        notices: rows.length ? [] : ['未捕获到目标接口「' + (groupMatch || pathname) + '」的数据，可勾选「重刷页面以捕获首屏接口」后重试。']
      };
    }
  };
}

export async function loadCustomSpecs() {
  try {
    if (chrome.storage?.local) {
      const data = await chrome.storage.local.get(CUSTOM_STORAGE_KEY);
      if (Array.isArray(data?.[CUSTOM_STORAGE_KEY])) {
        customSpecs = data[CUSTOM_STORAGE_KEY];
        return customSpecs;
      }
    }
  } catch { /* fallback */ }
  try {
    const parsed = JSON.parse(localStorage.getItem(CUSTOM_STORAGE_KEY) || '[]');
    if (Array.isArray(parsed)) customSpecs = parsed;
  } catch { customSpecs = []; }
  return customSpecs;
}

async function persistCustomSpecs() {
  try { localStorage.setItem(CUSTOM_STORAGE_KEY, JSON.stringify(customSpecs)); } catch { /* ignore */ }
  try {
    if (chrome.storage?.local) await chrome.storage.local.set({ [CUSTOM_STORAGE_KEY]: customSpecs });
  } catch { /* ignore */ }
}

export async function addCustomProjectSpec(spec) {
  const id = spec.id && /^[\w-]{2,64}$/.test(spec.id) && !customSpecs.some(s => s.id === spec.id) ?
    spec.id : 'custom-' + Date.now().toString(36);
  const cleanSpec = { ...spec, id, createdAt: Date.now() };
  customSpecs.unshift(cleanSpec);
  await persistCustomSpecs();
  return hydrateSpec(cleanSpec);
}

export async function removeCustomProjectSpec(id) {
  const before = customSpecs.length;
  customSpecs = customSpecs.filter(s => s.id !== id);
  if (customSpecs.length !== before) await persistCustomSpecs();
  discoveredModules.delete(id);
  return customSpecs.length !== before;
}

function isValidPluginObject(obj) {
  return !!obj && typeof obj === 'object' &&
    typeof obj.id === 'string' && typeof obj.name === 'string' &&
    typeof obj.collect === 'function' && typeof obj.extract === 'function';
}

// Auto-discover any *.js module dropped into projects/plugins/ without needing catalog.js edits!
export async function scanPluginDirectory() {
  const builtinFiles = new Set(
    builtinCatalog.map(p => (p.moduleURL || '').split('/').pop()).filter(Boolean)
  );
  const entries = await new Promise(resolve => {
    if (typeof chrome.runtime?.getPackageDirectoryEntry !== 'function') return resolve([]);
    try {
      chrome.runtime.getPackageDirectoryEntry(root => {
        if (!root) return resolve([]);
        root.getDirectory('projects/plugins', { create: false }, dir => {
          const reader = dir.createReader();
          const all = [];
          function readBatch() {
            reader.readEntries(batch => {
              if (!batch.length) return resolve(all);
              all.push(...batch);
              readBatch();
            }, () => resolve(all));
          }
          readBatch();
        }, () => resolve([]));
      });
    } catch { resolve([]); }
  });

  let newlyLoaded = 0;
  for (const entry of entries) {
    if (!entry.isFile || !entry.name.endsWith('.js') || builtinFiles.has(entry.name)) continue;
    try {
      const url = chrome.runtime.getURL('projects/plugins/' + entry.name) + '?t=' + Date.now();
      const mod = await import(url);
      for (const exported of Object.values(mod)) {
        if (isValidPluginObject(exported) && !builtinCatalog.some(b => b.id === exported.id)) {
          discoveredModules.set(exported.id, {
            ...exported,
            moduleURL: chrome.runtime.getURL('projects/plugins/' + entry.name),
            autoDiscovered: true,
            fileName: entry.name
          });
          newlyLoaded++;
        }
      }
    } catch (err) {
      console.warn('PageWeave plugin scan skipped', entry.name, err);
    }
  }
  return newlyLoaded;
}

export function getAllProjects() {
  const customHydrated = customSpecs.map(hydrateSpec);
  const discovered = [...discoveredModules.values()];
  return [...customHydrated, ...discovered, ...builtinCatalog];
}

// Parse JSON declarative plugin spec (either exported from PageWeave or written by AI).
export function parseDeclarativePluginJson(text) {
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('JSON 插件配置必须是对象格式。');
  }
  if (obj.kind === 'dom-rule' || obj.rowSelector) {
    if (typeof obj.rowSelector !== 'string' || !obj.rowSelector.trim()) {
      throw new Error('DOM 规则插件必须提供 rowSelector（行元素 CSS 选择器）。');
    }
    return {
      kind: 'dom-rule',
      id: obj.id,
      name: String(obj.name || '导入的 DOM 提取项目').slice(0, 60),
      host: String(obj.host || '').slice(0, 120),
      origin: String(obj.origin || '').slice(0, 200),
      description: String(obj.description || '').slice(0, 240),
      rowSelector: obj.rowSelector.trim().slice(0, 300),
      fields: Array.isArray(obj.fields) ? obj.fields.slice(0, 40).map(f => ({
        name: String(f.name || '').trim().slice(0, 60),
        selector: String(f.selector || '').trim().slice(0, 240),
        attr: String(f.attr || '').trim().slice(0, 40)
      })).filter(f => f.name) : [],
      driveMode: ['none', 'scroll', 'paginate'].includes(obj.driveMode) ? obj.driveMode : 'scroll',
      maxRounds: String(obj.maxRounds || '10'),
      selectedColumns: Array.isArray(obj.selectedColumns) ? obj.selectedColumns : null
    };
  }
  if (obj.kind === 'api-rule' || obj.pathname || obj.groupName) {
    return {
      kind: 'api-rule',
      id: obj.id,
      name: String(obj.name || '导入的接口采集项目').slice(0, 60),
      host: String(obj.host || '').slice(0, 120),
      origin: String(obj.origin || '').slice(0, 200),
      description: String(obj.description || '').slice(0, 240),
      pathname: String(obj.pathname || '').trim().slice(0, 240),
      groupName: String(obj.groupName || '').trim().slice(0, 300),
      driveMode: ['scroll', 'paginate', 'manual'].includes(obj.driveMode) ? obj.driveMode : 'scroll',
      reloadFirst: !!obj.reloadFirst,
      maxRounds: String(obj.maxRounds || '12'),
      selectedColumns: Array.isArray(obj.selectedColumns) ? obj.selectedColumns : null
    };
  }
  throw new Error('未识别的 JSON 配置：请包含 pathname / groupName（接口规则）或 rowSelector（DOM 规则）。');
}

// Remember the user-authorized FileSystemDirectoryHandle for projects/plugins in IndexedDB
// so pasting/importing or deleting .js plugins works directly from the Side Panel!
function openHandleDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DIR_DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DIR_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getSavedDirHandle() {
  try {
    const db = await openHandleDb();
    return await new Promise(resolve => {
      const tx = db.transaction(DIR_STORE, 'readonly');
      const req = tx.objectStore(DIR_STORE).get('pluginsDir');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

async function saveDirHandle(handle) {
  try {
    const db = await openHandleDb();
    await new Promise(resolve => {
      const tx = db.transaction(DIR_STORE, 'readwrite');
      tx.objectStore(DIR_STORE).put(handle, 'pluginsDir');
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch { /* ignore */ }
}

async function ensurePluginsDirHandle() {
  let handle = await getSavedDirHandle();
  if (handle) {
    const perm = await handle.queryPermission?.({ mode: 'readwrite' });
    if (perm === 'granted') return handle;
    const req = await handle.requestPermission?.({ mode: 'readwrite' }).catch(() => 'denied');
    if (req === 'granted') return handle;
  }
  if (typeof window.showDirectoryPicker !== 'function') {
    throw new Error('当前环境不支持直接写入目录，请将 .js 文件保存到扩展的 projects/plugins/ 目录后点「扫描本地插件」。');
  }
  handle = await window.showDirectoryPicker({ id: 'pwPluginsDir', mode: 'readwrite' });
  // If user picked PageWeave root instead of projects/plugins, navigate into projects/plugins automatically!
  if (handle.name !== 'plugins') {
    try {
      const proj = handle.name === 'projects' ? handle : await handle.getDirectoryHandle('projects');
      handle = await proj.getDirectoryHandle('plugins');
    } catch {
      throw new Error('请选择 PageWeave 扩展目录下的 projects/plugins 文件夹。');
    }
  }
  await saveDirHandle(handle);
  return handle;
}

export async function writeJsPluginToDirectory(rawCode, suggestedFileName = '') {
  if (!/\bcollect\b/.test(rawCode) || !/\bextract\b/.test(rawCode)) {
    throw new Error('JS 插件代码需导出包含 id、name、collect 和 extract 的项目对象（参考 PLUGIN_GUIDE.md）。');
  }
  const idMatch = rawCode.match(/\bid\s*:\s*['"]([\w-]+)['"]/);
  const baseName = (suggestedFileName.replace(/\.js$/i, '') || idMatch?.[1] || ('ai-plugin-' + Date.now().toString(36)))
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .slice(0, 48);
  const fileName = baseName + '.js';

  const dir = await ensurePluginsDirHandle();
  const fileHandle = await dir.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(rawCode);
  await writable.close();

  // Dynamically hot-import the newly written file immediately without reloading the extension!
  const url = chrome.runtime.getURL('projects/plugins/' + fileName) + '?t=' + Date.now();
  const mod = await import(url);
  let loadedProject = null;
  for (const exported of Object.values(mod)) {
    if (isValidPluginObject(exported)) {
      loadedProject = {
        ...exported,
        moduleURL: chrome.runtime.getURL('projects/plugins/' + fileName),
        autoDiscovered: true,
        fileName
      };
      discoveredModules.set(loadedProject.id, loadedProject);
    }
  }
  if (!loadedProject) {
    throw new Error('文件已写入 projects/plugins/' + fileName + '，但未检测到有效的导出项目对象。');
  }
  return loadedProject;
}

export async function tryDeleteDiscoveredJsFile(project) {
  if (!project?.autoDiscovered || !project?.fileName) return false;
  const handle = await getSavedDirHandle();
  if (!handle) return false;
  const perm = await handle.queryPermission?.({ mode: 'readwrite' });
  if (perm !== 'granted') return false;
  try {
    await handle.removeEntry(project.fileName);
    discoveredModules.delete(project.id);
    return true;
  } catch {
    return false;
  }
}
