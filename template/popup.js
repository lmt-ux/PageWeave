import { csv, download } from './exporters/download.js';
const byId = id => document.getElementById(id);

async function collect() {
  const { origin, rule } = await (await fetch('rule.json')).json();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const host = new URL(origin).hostname;
  byId('site').textContent = host;
  if (!tab.url || new URL(tab.url).origin !== origin) throw new Error('请先打开 ' + origin + ' 的列表页');
  const target = { tabId: tab.id };
  await chrome.scripting.executeScript({ target, files: ['collectors/privacy.js','collectors/dom.js','collectors/quality.js','collectors/lists.js'] });
  const [{ result }] = await chrome.scripting.executeScript({
    target, args: [origin, rule],
    func: (origin, rule) => location.origin === origin ? globalThis.PageWeave.lists.extract(rule) : null
  });
  if (!result?.rows.length) throw new Error('此页面未匹配到数据，请确认页面已加载且结构一致。');
  const { rows, total } = result;
  byId('status').textContent = '匹配 ' + total + ' 项，提取 ' + rows.length + ' 行，预览前 3 行';
  for (const row of rows.slice(0,3)) {
    const article = document.createElement('article');
    article.textContent = Object.values(row).filter(Boolean).join(' · ').slice(0,130);
    byId('preview').append(article);
  }
  byId('csv').disabled = byId('json').disabled = false;
  byId('csv').onclick = () => download(host + '.csv', csv(rows), 'text/csv;charset=utf-8');
  byId('json').onclick = () => download(host + '.json', JSON.stringify(rows, null, 2), 'application/json');
}
collect().catch(error => { byId('status').textContent = error.message; });