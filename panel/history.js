import { applyPatch, patchFor } from '../services/history.js';
import { download } from '../exporters/download.js';

const byId = id => document.getElementById(id);
const sample = text => !text ? '（空）' : text.length > 5000 ? text.slice(0,5000) + '\n…' : text;
let ticket = 0;

export async function compareSnapshots(repo, pageId) {
  const dialog = byId('comparison'), status = byId('diffStatus'), body = byId('diffBody');
  const from = byId('fromVersion'), to = byId('toVersion'), save = byId('saveDiff');
  const current = ++ticket;
  from.replaceChildren();
  to.replaceChildren();
  body.hidden = true;
  from.disabled = to.disabled = true;
  status.textContent = '正在读取版本…';
  dialog.onclose = () => {
    ++ticket;
    from.onchange = to.onchange = save.onclick = null;
    byId('beforeDiff').textContent = byId('afterDiff').textContent = '';
  };
  dialog.showModal();
  const versions = [];
  try {
    await repo.visitRevisions(pageId, ({ at, nodes, seq, truncated },number) => {
      if (current !== ticket) return false;
      versions.push({ number, at, nodes, seq, truncated });
    });
    if (current !== ticket) return;
    if (versions.length < 2) throw new Error('本页至少需要两版快照。');
    for (const version of versions) {
      const label = '#' + version.number + ' · ' + new Date(version.at).toLocaleTimeString('zh-CN',{hour12:false}) +
        ' · ' + version.nodes + ' 节点' + (version.truncated ? ' · 有截断' : '');
      if (version.number < versions.length) from.add(new Option(label,version.number));
      if (version.number > 1) to.add(new Option(label,version.number));
    }
    from.value = String(versions.length - 1);
    to.value = String(versions.length);
    from.disabled = to.disabled = false;
  } catch (error) { status.textContent = error.message; return; }

  async function compare() {
    const order = ++ticket;
    const a = versions[Number(from.value)-1], b = versions[Number(to.value)-1];
    body.hidden = true;
    save.onclick = null;
    if (a.number >= b.number) {
      status.textContent = '请选择时间先后不同的两个版本，较早版本放在上方。';
      return;
    }
    status.textContent = '正在重建结构…';
    let before, after, html = '';
    try {
      await repo.visitRevisions(pageId, ({patch},number) => {
        if (order !== ticket) return false;
        html = applyPatch(html,patch);
        if (number === a.number) before = html;
        if (number === b.number) { after = html; return false; }
      });
      if (order !== ticket) return;
      if (after === undefined) throw new Error('该档案已不可用。');
      const patch = patchFor(before,after);
      const { start,remove,insert } = patch;
      const line = before.slice(0,start).split('\n').length;
      const changes = b.seq - a.seq;
      status.textContent = '期间记录了 ' + changes + ' 条 DOM 变更。' + (before === after ?
        '两版精简结构相同。' : '第 ' + line + ' 行起，替换区段 −' + remove + ' / +' + insert.length + ' 字符。区段内可能含未变化的内容。');
      byId('beforeDiff').textContent = before === after ? '相同' : sample(before.slice(start,start+remove));
      byId('afterDiff').textContent = before === after ? '相同' : sample(insert);
      save.onclick = () => download('PageWeave-diff-' + a.number + '-' + b.number + '.json',
        JSON.stringify({pageId, from:{...a,html:before}, to:{...b,html:after}, changes, line, patch},null,2),
        'application/json;charset=utf-8');
      body.hidden = false;
    } catch (error) { if (order === ticket) status.textContent = error.message; }
  }
  from.onchange = to.onchange = compare;
  await compare();
}
