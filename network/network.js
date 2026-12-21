import { recordingBridge } from './recording.js';
import { categories, summarize, networkRecord, size, matches } from '../services/network.js';
import { ArchiveRepository } from '../repositories/archive.js';
import { downloadNetwork } from '../exporters/network.js';
import { resourceAction } from './content.js';

const $ = id => document.getElementById(id);
const node = (tag, text = '') => {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
};
const tools = chrome.devtools;
const repo = new ArchiveRepository();
const tabId = tools.inspectedWindow.tabId;
const bridge = recordingBridge(repo,tabId);
const maxRows = 3000, pageSize = 100;
const colors = { fetch:'#2689bb', js:'#c7932c', css:'#a766c6', img:'#218d78', media:'#cb685d', font:'#587bdd' };
let entries = [], filtered = [], selected, seq = 0, dropped = 0, page = 0, active = false;
let category = 'all', queued, toast, detailVersion = 0;
const tabs = new Map();
function message(text) {
  $('notice').textContent = text;
  $('notice').hidden = false;
  clearTimeout(toast);
  toast = setTimeout(() => { $('notice').hidden = true; },4500);
}
function listen(entry) {
  if (!active) return;
  const row = summarize(entry,++seq);
  if (!row) return;
  bridge.capture(row,entry);
  entries.push({row,entry});
  if (entries.length > maxRows) {
    if (entries.shift() === selected) closeDetails();
    dropped++;
  }
  if (!queued) queued = setTimeout(render,120);
}
function toggle() {
  active = !active;
  if (active) tools.network.onRequestFinished.addListener(listen);
  else {
    tools.network.onRequestFinished.removeListener(listen);
    bridge.flush();
  }
  $('state').classList.toggle('live',active);
  $('start').classList.toggle('live',active);
  $('state').textContent = active ? '监听中' : '已停止';
  $('start').textContent = active ? '停止监听' : '开始监听';
  render();
}
function clear() {
  entries = [];
  dropped = page = 0;
  closeDetails();
  reset();
}
tools.network.onNavigated.addListener(() => { if (active && !$('keep').checked) clear(); });
$('start').onclick = toggle;
$('clear').onclick = clear;
for (const [key,name] of Object.entries(categories)) {
  const button = node('button',name), counter = node('span','0');
  button.append(counter);
  button.onclick = () => { category = key; refilter(); };
  $('categories').append(button);
  tabs.set(key,{button,counter});
}
function reset() {
  $('search').value = $('method').value = $('status').value = '';
  category = 'all';
  refilter();
}
function refilter() { page = 0; $('grid').scrollTop = 0; render(); }
$('reset').onclick = reset;
$('search').oninput = $('method').onchange = $('status').onchange = refilter;
$('back').onclick = () => { page--; $('grid').scrollTop=0; render(); };
$('next').onclick = () => { page++; $('grid').scrollTop=0; render(); };

function timeline() {
  const canvas = $('overview'), width = canvas.clientWidth, height = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = width*dpr;
  canvas.height = height*dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr,dpr);
  let start = Infinity, end = 0;
  for (const {row} of filtered) {
    start = Math.min(start,row.at);
    end = Math.max(end,row.at + (row.ms || 0));
  }
  const span = Math.max(1,end-start);
  $('period').textContent = filtered.length ? (span/1000).toFixed(2) + ' s' : '';
  for (const {row:r} of filtered) {
    ctx.fillStyle = colors[r.category] || '#739795';
    ctx.globalAlpha = .69;
    ctx.fillRect((r.at-start)*width/span,13+r.id%8*4,Math.max(2,(r.ms||0)*width/span),3);
  }
  return {start,span};
}
window.addEventListener('resize',timeline);
function render() {
  clearTimeout(queued);
  queued = null;
  const methods = [...new Set(entries.map(item => item.row.method))].sort();
  const method = $('method').value;
  if ($('method').dataset.list !== methods.join(',')) {
    $('method').replaceChildren(new Option('全部方法',''),...methods.map(m=>new Option(m,m)));
    $('method').dataset.list = methods.join(',');
    if (methods.includes(method)) $('method').value = method;
  }
  const filter = {method:$('method').value,status:$('status').value,search:$('search').value.trim(),category:'all'};
  const found = entries.filter(i => matches(i.row,filter));
  const counts = {all:found.length};
  for (const {row} of found) counts[row.category] = (counts[row.category]||0)+1;
  for (const [key,{button,counter}] of tabs) {
    counter.textContent = counts[key] || 0;
    button.setAttribute('aria-pressed',String(category===key));
  }
  filtered = found.filter(i => category==='all' || i.row.category===category).reverse();
  if (selected && !filtered.includes(selected)) closeDetails();
  const pages = Math.max(1,Math.ceil(filtered.length/pageSize));
  page = Math.min(pages-1,Math.max(0,page));
  const {start,span} = timeline();
  const rows = document.createDocumentFragment();
  for (const item of filtered.slice(page*pageSize,(page+1)*pageSize)) {
    const r = item.row, url = new URL(r.path), tr = node('tr');
    const name = node('td',url.pathname.split('/').at(-1) || url.hostname);
    name.append(node('small',url.host));
    name.title = r.path;
    const status = node('td',r.status || '失败');
    status.className = r.status && r.status < 400 ? 'ok' : 'bad';
    const cell = node('td'), bar = node('i');
    bar.style.marginLeft = (r.at-start)*98/span + '%';
    bar.style.width = (r.ms || 0)*98/span + '%';
    bar.style.setProperty('--bar',colors[r.category] || '#739795');
    cell.append(bar);
    tr.tabIndex = 0;
    tr.setAttribute('aria-selected',String(item === selected));
    tr.append(name,node('td',r.method),status,node('td',categories[r.category]),node('td',r.initiator || '—'),
      node('td',size(r.bytes)),node('td',r.ms == null ? '—' : r.ms + ' ms'),cell);
    tr.onclick = () => show(item);
    tr.onkeydown = e => { if (e.key === 'Enter') show(item); };
    rows.append(tr);
  }
  $('requests').replaceChildren(rows);
  $('empty').hidden = !!filtered.length;
  $('empty').textContent = entries.length ? '没有符合条件的请求。试试重置筛选。' : active ?
    '正在监听当前标签。操作网页或刷新，已完成的请求会显示在这里。' :
    '点击「开始监听」，再操作或刷新当前页面。仅保留最近 3,000 条请求。';
  $('total').textContent = filtered.length + ' / ' + entries.length + ' 个请求';
  $('volume').textContent = '已知大小 ' + size(filtered.reduce((n,i) => n+(i.row.bytes||0),0));
  $('dropped').textContent = dropped ? '已移除最早 ' + dropped + ' 条' : '';
  $('out').disabled = $('save').disabled = !filtered.length;
  $('page').textContent = (page+1) + ' / ' + pages;
  $('back').disabled = page === 0;
  $('next').disabled = page >= pages-1;
}

function closeDetails() {
  selected = null;
  detailVersion++;
  $('detail').hidden = true;
  $('body').textContent = $('path').textContent = '';
  $('facts').replaceChildren();
}
$('close').onclick = () => { closeDetails(); render(); };
function facts(title, values) {
  const dl = node('dl');
  for (const [key,value] of values) dl.append(node('dt',key),node('dd',value ?? '—'));
  $('facts').append(node('h3',title),values.length ? dl : node('p','无可展示字段'));
}
function show(item) {
  closeDetails();
  selected = item;
  const row = item.row;
  $('detail').hidden = $('preview').disabled = $('download').disabled = false;
  $('body').hidden = true;
  $('fetch').disabled = row.method !== 'GET' || row.category === 'socket';
  $('path').textContent = row.method + '  ' + row.path;
  facts('常规',[['状态',row.status || '失败'],['类型',row.mime],['传输大小',size(row.bytes)],['正文大小',size(row.decodedBytes)],
    ['请求时间',new Date(row.at).toLocaleTimeString()],['参数名',row.queryKeys.join(' · ') || '无']]);
  facts('请求头 · 安全字段',row.requestHeaders);
  facts('响应头 · 安全字段',row.responseHeaders);
  facts('耗时',Object.entries(row.timings).map(([key,value])=>[key,value+' ms']));
  $('detail').scrollTop=0;
  render();
}
function confirmDialog(id) {
  return new Promise(resolve => {
    const dialog = $(id);
    dialog.returnValue = '';
    dialog.onclose = () => resolve(dialog.returnValue === 'yes');
    dialog.showModal();
  });
}
for (const name of ['preview','download','fetch']) $(name).onclick = async () => {
  const item = selected, version = detailVersion;
  if (!item) return;
  if (name === 'fetch') {
    $('target').textContent = item.row.path;
    if (!await confirmDialog('confirmGET') || detailVersion !== version) return;
  }
  const button = $(name);
  button.disabled = true;
  try {
    const result = await resourceAction(item,name);
    if (name !== 'preview') message(result);
    else if (version === detailVersion) {
      $('body').hidden = false;
      $('body').textContent = result;
    }
  } catch (error) { message(error.message); }
  finally { if (version === detailVersion) button.disabled = false; }
};
$('out').onclick = async () => {
  try { await downloadNetwork(filtered.map(i=>i.row).reverse()); }
  catch (error) { message(error.message); }
};
$('save').onclick = async () => {
  const selectedRows = filtered.map(i=>networkRecord(i.row)).reverse();
  try {
    const key = 'recording:' + tabId;
    const id = (await chrome.storage.session.get(key))[key];
    const session = id && await repo.get(id);
    const track = Object.values(session?.tracks || {}).find(t => !t.closedAt && t.tabId === tabId);
    const doc = session?.documents.find(d => d.id === track?.pageId);
    if (!doc) throw new Error('请先在被检查的标签页点击 PageWeave 图标采集快照，再加入档案。');
    const rows=session.scope==='single' ? selectedRows.filter(r=>r.at>=session.networkSince) : selectedRows;
    if (!rows.length) throw new Error('没有属于当前网页的请求，原清单已保留。');
    const omitted=selectedRows.length-rows.length;
    $('destination').textContent = rows.length + ' 条请求 → ' + doc.title + ' · ' + doc.url +
      (omitted ? '（已排除建档范围前的 '+omitted+' 条请求）' : '');
    if (!await confirmDialog('confirmSave')) return;
    const reply = await chrome.runtime.sendMessage({type:'saveNetwork',id:session.id,pageId:doc.id,rows,tabId});
    if (!reply?.ok) throw new Error(reply?.error || '档案写入失败');
    message('已保存 ' + rows.length + ' 条请求摘要，侧栏导出时可勾选「网络请求」。');
  } catch (error) { message(error.message); }
};
render();
