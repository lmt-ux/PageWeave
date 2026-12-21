import { archiveInfo } from './webpage.js';

const $ = id => document.getElementById(id);

export function setupArchives({ open, remove, refresh }) {
  const dialog = $('archives');
  const list = $('archiveRows');
  const search = $('archiveSearch');
  const all = $('selectArchives');
  const status = $('archiveStatus');
  const confirm = $('confirm');
  const chosen = new Set();
  let records = [];
  let current;
  let visible = [];
  let pending = [];
  let busy = false;

  function selection() {
    all.disabled = !visible.length;
    all.checked = !!visible.length && chosen.size === visible.length;
    all.indeterminate = !!chosen.size && !all.checked;
    $('delete').disabled = !chosen.size;
    status.textContent = chosen.size ? '已选 ' + chosen.size + ' 份' : '点击标题打开档案';
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    visible = records.filter(item => [item.label, item.host].some(value => value.toLowerCase().includes(query)));
    $('archiveTotal').textContent = visible.length + ' 份';
    list.replaceChildren();
    for (const { id, label, host, when, tag } of visible) {
      const row = document.createElement('div');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = chosen.has(id);
      box.setAttribute('aria-label', '选择 ' + label + ' ' + when);
      box.onchange = () => {
        if (box.checked) chosen.add(id);
        else chosen.delete(id);
        selection();
      };
      const button = document.createElement('button');
      const title = document.createElement('span');
      const meta = document.createElement('small');
      if (id === current) button.setAttribute('aria-current', 'true');
      title.textContent = label;
      meta.textContent = [tag, host, when].filter(Boolean).join(' · ');
      button.title = label + '\n' + meta.textContent;
      button.append(title, meta);
      button.onclick = () => {
        dialog.close();
        open(id);
      };
      row.append(box, button);
      list.append(row);
    }
    if (!visible.length) list.textContent = query ? '没有匹配的档案' : '暂无档案';
    selection();
  }

  search.oninput = () => {
    chosen.clear();
    render();
    list.scrollTop = 0;
  };
  all.onchange = () => {
    chosen.clear();
    if (all.checked) for (const item of visible) chosen.add(item.id);
    for (const box of list.querySelectorAll('input')) box.checked = all.checked;
    selection();
  };
  $('sessions').onclick = () => {
    search.value = '';
    search.oninput();
    dialog.showModal();
  };
  $('closeArchives').onclick = () => dialog.close();
  dialog.oncancel = event => {
    if (busy) event.preventDefault();
  };
  $('delete').onclick = () => {
    pending = [...chosen];
    $('confirmTitle').textContent = '删除所选的 ' + pending.length + ' 份档案？';
    confirm.returnValue = '';
    confirm.showModal();
  };
  confirm.onclose = async () => {
    if (confirm.returnValue !== 'remove' || busy) return;
    busy = dialog.inert = true;
    let count = 0;
    let problem = '';
    try {
      for (const id of pending) {
        status.textContent = '正在删除 ' + (count + 1) + ' / ' + pending.length;
        try {
          await remove(id);
          chosen.delete(id);
        } catch (error) {
          problem ||= error.message;
        }
        count++;
      }
      records = records.filter(item => !pending.includes(item.id) || chosen.has(item.id));
      await refresh();
    } catch (error) {
      problem = '刷新失败，' + error.message;
    } finally {
      busy = dialog.inert = false;
      render();
      status.textContent = '已删除 ' + (pending.length - chosen.size) + ' 份' +
        (chosen.size ? '，失败 ' + chosen.size + ' 份，可重试' : '') + (problem ? '。' + problem : '');
    }
  };

  return {
    update(sessions, session) {
      records = sessions.map(archiveInfo);
      current = session?.id;
      const name = session ? archiveInfo(session).label : '档案管理';
      $('archiveName').textContent = name;
      $('archiveCount').textContent = records.length;
      $('sessions').title = '管理档案 · ' + name;
      if (!dialog.open || busy || confirm.open) return;
      const ids = new Set(records.map(item => item.id));
      for (const id of chosen) if (!ids.has(id)) chosen.delete(id);
      render();
    }
  };
}
