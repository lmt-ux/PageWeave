import { groups, presets, exportSelection } from '../exporters/selection.js';
import { exportArchive } from '../exporters/project.js';
import { size } from '../services/network.js';

const $ = id=>document.getElementById(id);
const boxes = new Map();
const included = () => [...boxes].filter(([,b])=>b.checked).map(([name])=>name);
function describe() {
  const full = $('preset').value === 'legacy';
  const selected = included();
  const n = Number($('exportScope').dataset.count || 1);
  $('exportScope').disabled = full;
  $('exportGroups').hidden = full;
  $('exportSummary').textContent = full ? '兼容 V0.5 全量导出，包含所有页面、历史和截图。' :
    selected.length ? n + ' 份记录 · 摘要 + ' + selected.length + ' 类资料' : n + ' 份记录 · 摘要与索引 · ' + (n+3) + ' 个文件';
  const count = Number($('exportScope').dataset.network || 0);
  const notes = [];
  if (!full && $('exportScope').value==='one' && Number($('exportScope').dataset.related)>1) notes.push('本段还包含其他页面，选择「本次录制」可保留跳转前后的操作。');
  if (!full && selected.includes('linksTrace')) notes.push('包含操作路径、请求、已采样的响应字段和 DOM 变更，分享前请检查。');
  if (full || selected.includes('images')) notes.push('截图未经脱敏。');
  if (full || selected.includes('network')) notes.push(count ? '所选范围已关联 ' + count + ' 条网络请求。' : '还没有关联的请求。请在 F12 → PageWeave 中选择「加入本页档案」。');
  $('exportHelp').hidden = !notes.length;
  $('exportHelp').textContent = notes.join(' ');
}
function choose() {
  const keys = presets[$('preset').value];
  if (keys) for (const [key,box] of boxes) box.checked = keys.includes(key);
  describe();
}
export function setupSelection(state,repo,run,toast) {
  for (const [key,name] of Object.entries(groups)) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = key;
    box.onchange = () => { $('preset').value = 'custom'; updateSelection(state); };
    boxes.set(key,box);
    label.append(box,document.createTextNode(name));
    $('exportGroups').append(label);
  }
  $('preset').onchange = () => { choose(); updateSelection(state); };
  $('exportScope').onchange = () => updateSelection(state);
  const optionsForSelection=()=>({
    task:$('task').value.trim(),selectedPage:state.page?.id,
    wholeSegment:$('exportScope').value==='segment',allPages:$('exportScope').value==='all',include:included()
  });
  $('archive').onclick = () => run(async()=>{
    const session = state.session;
    if (!session || !state.page) return;
    const options = optionsForSelection();
    const legacy = $('preset').value === 'legacy';
    if ((legacy || options.include.includes('images')) && !confirm('导出范围包含原始截图，可能有个人信息。确定打包？')) return;
    if (!legacy && options.include.includes('linksTrace') && Number($('exportScope').dataset.samples) &&
        !confirm('操作关联中有响应样本，可能含个人信息，确认将样本一起导出？')) return;
    const button = $('archive');
    button.disabled = true;
    button.dataset.busy = 'yes';
    const label = [...button.childNodes];
    button.textContent = '打包中…';
    try {
      if (legacy) {
        await exportArchive(repo,session,options);
        toast('已生成全量档案');
      } else {
        const {count,bytes} = await exportSelection(repo,session,options);
        toast('已打包 ' + count + ' 个文件 · ' + size(bytes));
      }
    } finally {
      button.dataset.busy = 'no';
      button.replaceChildren(...label);
      button.disabled = !state.page;
    }
  });
}
export function updateSelection({session,page}) {
  if (!session) return;
  const scope = $('exportScope');
  if (scope.dataset.session !== session.id) {
    scope.dataset.session = session.id;
    delete scope.dataset.beforeLegacy;
    scope.value = 'one';
    $('preset').value = 'brief';
    choose();
  }
  scope.options[0].textContent=session.scope==='single'?'仅所选记录':'仅所选页';
  scope.dataset.pages = session.documents.length;
  if ($('preset').value === 'legacy') {
    scope.dataset.beforeLegacy ??= scope.value;
    scope.value = 'all';
  } else if (scope.dataset.beforeLegacy) {
    scope.value = scope.dataset.beforeLegacy;
    delete scope.dataset.beforeLegacy;
  }
  const segment=session.documents.find(d=>d.id===page?.id)?.segmentId;
  const related=segment ? session.documents.filter(d=>d.segmentId===segment):[];
  scope.dataset.related=related.length;
  const option=scope.querySelector('option[value="segment"]');
  if (option) {
    option.disabled=!segment;
    option.textContent='本次录制 · '+related.length+' 页';
    if (!segment && scope.value==='segment') scope.value='one';
    if (scope.value!=='all' && scope.dataset.activeSegment!==(segment||'')) {
      scope.value=segment && session.scope!=='single' ? 'segment':'one';
    }
    if (scope.value!=='all') scope.dataset.activeSegment=segment||'';
  }
  const all = scope.value === 'all';
  const docs=all ? session.documents : scope.value==='segment'?related:session.documents.filter(d=>d.id===page?.id);
  scope.dataset.count=docs.length;
  scope.dataset.samples=docs.reduce((n,d)=>n+(d.sampleCount||0),0);
  scope.dataset.network=docs.reduce((n,d)=>n+(d.networkCount||0),0);
  describe();
}
