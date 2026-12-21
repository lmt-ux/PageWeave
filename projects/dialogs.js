import {
  addCustomProjectSpec,
  parseDeclarativePluginJson,
  writeJsPluginToDirectory
} from './customProjects.js';
import { getSelectionSnapshot } from './results.js';

const $ = id => document.getElementById(id);

function parseGroupEndpoint(groupName) {
  // Format: "GET /api/v2/orders · $.data.records" or "POST /graphql (Op) · $.data..."
  const [left] = String(groupName || '').split(' · ');
  const parts = left.trim().split(/\s+/);
  return parts[1] || '';
}

export function setupProjectDialogs({
  getSelected,
  getTargetTab,
  isBusy,
  readOptions,
  pluginFileName,
  onDeleteConfirmed,
  onProjectCreated,
  onPluginWritten,
  onMessage,
  notify
}) {
  let pendingDelete = null;

  function askDeleteProject(project) {
    if (isBusy() || !project) return;
    pendingDelete = project;
    $('deleteProjectTitle').textContent = '删除「' + project.name + '」？';
    $('deleteProjectNote').textContent = project.custom
      ? '该自定义专属项目及其保存的规则将从本机永久移除（移除前可通过「导出配置」备份 JSON）。'
      : '该项目将从工作台列表中移除，并清空保存的运行参数与结果（如需从磁盘清理文件，可删除 ' + pluginFileName(project) + '）。';
    const dialog = $('confirmDeleteProject');
    dialog.returnValue = '';
    dialog.showModal();
  }

  $('confirmDeleteProject').onclose = () => {
    const target = pendingDelete;
    pendingDelete = null;
    if ($('confirmDeleteProject').returnValue === 'remove' && target) {
      onDeleteConfirmed(target);
    }
  };

  function setupSaveAsProjectDialog() {
    const dialog = $('saveProjectDialog');
    const form = $('saveProjectForm');
    let draftSpec = null;

    $('saveAsProject').onclick = () => {
      const snap = getSelectionSnapshot();
      const selected = getSelected();
      const targetTab = getTargetTab();
      if (!snap.hasRows || !selected) return;

      const chosenGroup = snap.filterValue || snap.filteredRows[0]?.['接口分组'] || '';
      const pathname = parseGroupEndpoint(chosenGroup);
      const host = targetTab.host || (targetTab.fullUrl ? new URL(targetTab.fullUrl).hostname : '');
      const origin = targetTab.fullUrl ? new URL(targetTab.fullUrl).origin : '';
      const currentOpts = readOptions(selected);

      draftSpec = {
        kind: 'api-rule',
        host,
        origin,
        pathname,
        groupName: chosenGroup,
        driveMode: currentOpts.driveMode || 'scroll',
        reloadFirst: !!currentOpts.reloadFirst,
        maxRounds: String(currentOpts.maxRounds || '12'),
        selectedColumns: snap.activeColumns.filter(c => c !== '接口分组')
      };

      const shortPath = pathname.split('/').filter(Boolean).slice(-2).join('/') || '列表';
      $('saveProjName').value = (host ? host + ' · ' : '') + shortPath + ' 采集';
      $('saveProjHost').value = host;
      $('saveProjEndpoint').textContent = (chosenGroup || '当前筛选接口') +
        '（保留 ' + draftSpec.selectedColumns.length + ' 个已勾选字段列）';
      dialog.showModal();
      $('saveProjName').focus();
    };

    $('cancelSaveProj').onclick = () => dialog.close();
    form.onsubmit = async ev => {
      ev.preventDefault();
      if (!draftSpec) return;
      const name = $('saveProjName').value.trim() || '自定义接口采集';
      const host = $('saveProjHost').value.trim();
      const created = await addCustomProjectSpec({
        ...draftSpec,
        name,
        host,
        origin: host && draftSpec.origin?.includes(host) ? draftSpec.origin : (host ? 'https://' + host : '')
      });
      dialog.close();
      notify?.('已保存为专属项目「' + created.name + '」');
      onProjectCreated(created);
    };
  }

  function setupImportPluginDialog() {
    const dialog = $('importPluginDialog');
    const form = $('importPluginForm');
    const fileInput = $('importPluginFile');
    const codeArea = $('importPluginCode');
    const errEl = $('importPluginError');
    let pickedFileName = '';

    $('openImportPlugin').onclick = () => {
      form.reset();
      codeArea.value = '';
      pickedFileName = '';
      errEl.hidden = true;
      dialog.showModal();
      codeArea.focus();
    };
    $('cancelImportPlugin').onclick = () => dialog.close();

    fileInput.onchange = async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      pickedFileName = file.name;
      codeArea.value = await file.text();
      errEl.hidden = true;
    };

    form.onsubmit = async ev => {
      ev.preventDefault();
      errEl.hidden = true;
      const raw = codeArea.value.trim();
      if (!raw) {
        errEl.textContent = '请选择插件文件或粘贴 JSON / JS 插件代码。';
        errEl.hidden = false;
        return;
      }
      $('confirmImportPlugin').disabled = true;
      try {
        let created;
        if (raw.startsWith('{')) {
          const spec = parseDeclarativePluginJson(raw);
          created = await addCustomProjectSpec(spec);
          notify?.('已导入配置项目「' + created.name + '」');
        } else {
          created = await writeJsPluginToDirectory(raw, pickedFileName);
          await onPluginWritten(created);
          notify?.('已写入 plugins 目录并热加载「' + created.name + '」');
        }
        dialog.close();
        onProjectCreated(created);
      } catch (error) {
        errEl.textContent = error.message || '导入失败，请检查代码或 JSON 格式。';
        errEl.hidden = false;
      } finally {
        $('confirmImportPlugin').disabled = false;
      }
    };
  }

  function setupCodeViewerDialog() {
    $('closeCode').onclick = () => $('codeDialog').close();
    $('viewCode').onclick = async () => {
      const selected = getSelected();
      if (isBusy() || !selected?.moduleURL) return;
      try {
        const url = selected.moduleURL;
        if (!url.startsWith(chrome.runtime.getURL('projects/plugins/'))) {
          throw new Error('插件源码必须来自扩展内置的 projects/plugins 目录。');
        }
        const res = await fetch(url);
        if (!res.ok) throw new Error('无法读取当前插件源码。');
        $('codeTitle').textContent = selected.name + ' · ' + url.split('/').pop().split('?')[0];
        $('codeBody').textContent = await res.text();
        $('codeDialog').showModal();
        $('codeDialog').scrollTop = 0;
      } catch (error) {
        onMessage?.(error.message);
      }
    };
  }

  setupSaveAsProjectDialog();
  setupImportPluginDialog();
  setupCodeViewerDialog();

  return { askDeleteProject };
}
