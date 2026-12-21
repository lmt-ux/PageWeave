import '../../collectors/privacy.js';
import '../../collectors/dom.js';
import {xhsComments} from '../plugins/xhsComments.js';
import {mergePost} from './model.js';
import {identity} from '../../tasks/store.js';

// When the user closed a detail dialog before the next snapshot, its last
// page-local DOM removal can still hold a partial article. Never join across URLs.
async function restoreFragment(entries,page,fragment) {
  const url=new URL(page.url);
  if (!/^\/(?:explore|search_result(?:_ai)?|discovery\/item)\/[\w-]{6,80}\/?$/.test(url.pathname) ||
      fragment.content.querySelector('#noteContainer,.note-container')) return null;
  const paths=[...entries.keys()].filter(k=>k.startsWith(page.folder+'history/changes/') && k.endsWith('.jsonl')).sort();
  let end,comments,size=0;
  for (const path of paths) {
    const f=entries.get(path);
    if ((size+=f.size)>8e6) break;
    for (const line of (await f.text()).split('\n')) {
      if (!/noteContainer|comments-container/.test(line)) continue;
      let e;
      try { e=JSON.parse(line); } catch { continue; }
      if (e.pagePath!==url.origin+url.pathname) continue;
      if (e.op==='remove' && e.before?.html?.includes('id="noteContainer"')) end=e;
      if (e.op==='add' && e.after?.html?.includes('class="comments-container"') &&
          e.after.html.includes('comment-item')) comments=e;
    }
  }
  if (!end) return null;
  const doc=document.createElement('template');
  doc.innerHTML=end.before.html;
  const detail=doc.content.querySelector('#noteContainer');
  if (!detail?.querySelector('#detail-desc,#detail-title')) return null;
  let anchor;
  if (comments && comments.seq<end.seq && !detail.querySelector('.comment-item')) {
    const wrapper=document.createElement('template');
    wrapper.innerHTML=comments.after.html;
    const container=wrapper.content.querySelector('.comments-container');
    const old=detail.querySelector('.comments-container');
    if (container && old) {
      const total=old.querySelector('.total');
      if (total) container.querySelector('.total')?.replaceWith(total);
      old.replaceWith(container);
      anchor={node:container,path:comments.path};
    }
  }
  fragment.content.append(detail);
  return {anchor,at:new Date(end.at).toISOString()};
}

// Parse only the inert structure snapshots. Never insert an imported node into a live page.
export async function readFolder(files) {
  const entries=new Map(Array.from(files,f=>[f.webkitRelativePath.split('/').slice(1).join('/'),f]));
  const index=entries.get('ai/index.json');
  if (!index || index.size>4e6) throw Error('请选择含 ai/index.json 和 pages 的 PageWeave 导出文件夹。');
  const manifest=JSON.parse(await index.text());
  if (!Array.isArray(manifest.pages)) throw Error('无法识别网页索引。');
  const posts=new Map(), rows=new Map();
  const options=xhsComments.prepareOptions();
  let pages=0,size=0;
  for (const page of manifest.pages) {
    if (!/^pages\/\d+\/$/.test(page.folder) || !xhsComments.matches(page.url)) continue;
    const structure=entries.get(page.folder+'structure/structure.html.txt');
    if (!structure) continue;
    if (structure.size>10e6 || (size+=structure.size)>120e6 || pages>=350) throw Error('页面结构过大，请缩小导出范围后重试。');
    const summary=entries.get(page.folder+'summary.json');
    let at='';
    try {
      if (summary?.size<1e6) at=new Date(JSON.parse(await summary.text()).at).toISOString();
    } catch {}
    const fragment=document.createElement('template');
    fragment.innerHTML=await structure.text();
    const partial=await restoreFragment(entries,page,fragment);
    const data=await xhsComments.collect(options,{url:page.url,title:String(page.title||''),at:partial?.at||at,partial,root:fragment.content});
    for (const p of data.posts) posts.set(p['帖子ID'],mergePost(posts.get(p['帖子ID']),p));
    for (const row of data.rows) rows.set(identity('xhs-comments',row),row);
    pages++;
    if (pages%4===0) await new Promise(resolve=>setTimeout(resolve,0));
  }
  if (!posts.size) throw Error('未找到小红书帖子。请导入勾选了「页面结构」的 AI 文件夹。');
  const full=[...posts.values()].filter(p=>p['详情Path']).length;
  const recovered=[...posts.values()].filter(p=>p['采集状态']==='历史片段').length;
  return {posts:[...posts.values()],rows:[...rows.values()],imported:true,
    metrics:[['帖子',posts.size],['有详情',full],['已采评论',rows.size]],
    notices:[],recovered,label:'导入 '+pages+' 页 · '+full+' 篇含详情'};
}
