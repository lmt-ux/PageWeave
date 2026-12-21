// All text comes from the captured DOM. Use text nodes, never page markup.
const paths={
  search:'M19 10.5a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16.5 16.5 22 22',
  heart:'M12 21C8 18 2 14 2 8.4 2 3.2 8.5 1.4 12 6c3.5-4.6 10-2.8 10 2.4C22 14 16 18 12 21Z',
  star:'m12 2 3 6.4 7 1-5 5 1.2 7L12 18l-6.2 3.4L7 14.4l-5-5 7-1z',
  chat:'M21.5 11.6a9.5 9 0 0 1-13.3 8.3L3 21l1.2-4.5a9.5 9 0 1 1 17.3-4.9ZM8.2 12h.1m3.6 0h.1m3.7 0h.1',
  close:'M5 5l14 14M5 19 19 5', left:'M15 5l-7 7 7 7',right:'M9 5l7 7-7 7',down:'m5 9 7 7 7-7',
  pop:'M14 3h7v7M21 3l-9 9M10 4H4v16h16v-6',download:'M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5',
  play:'M8 5v14l11-7z',stack:'M6 3h14v14M3 6h14v15H3z',
  table:'M3 4h18v16H3zM3 9h18M3 14h18M9 9v11',grid:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  info:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v5M12 7.5v.3'
};
export function el(tag,cls='',value='') {
  const node=document.createElement(tag);
  if (cls) node.className=cls;
  if (value!=='' && value!=null) node.textContent=String(value);
  return node;
}
export function icon(name) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  const path=document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',paths[name]);
  if (name==='play') path.setAttribute('fill','currentColor');
  svg.append(path);
  return svg;
}
export function button(cls,label,action,glyph='',iconOnly=false) {
  const b=el('button',cls);
  b.type='button';
  b.setAttribute('aria-label',label);
  if (glyph) b.append(icon(glyph));
  if (iconOnly) b.title=label;
  else b.append(document.createTextNode(label));
  b.onclick=action;
  return b;
}
export function stat(symbol,text) {
  const s=el('span','stat');
  s.append(icon(symbol),document.createTextNode(text));
  return s;
}
export function mediaURL(raw) {
  try {
    const u=new URL(raw);
    if (u.protocol==='https:' && !u.port && /(^|\.)(xhscdn\.com|xiaohongshu\.com)$/i.test(u.hostname) && !u.pathname.includes('[redacted]')) return u.origin+u.pathname;
  } catch {}
  return '';
}
export function picture(url,alt,failed,eager=false) {
  const img=el('img');
  img.alt=alt;
  img.referrerPolicy='no-referrer';
  img.loading=eager?'eager':'lazy';
  img.decoding='async';
  img.onerror=()=>{img.remove();failed?.();};
  img.onload=()=>{img.classList.add('loaded');};
  if (mediaURL(url)) img.src=mediaURL(url);
  else queueMicrotask(img.onerror);
  return img;
}
export function avatar(author,url) {
  const a=el('span','avatar',Array.from(author||'匿')[0]);
  if (url) a.append(picture(url,''));
  return a;
}
export function nameFor(post) {
  return post['帖子标题'] || post['帖子正文']?.replace(/\s+/g,' ').trim().slice(0,78) || '';
}
export function fallback(post,idx,message) {
  const card=el('div','placeholder tone'+idx%5);
  const content=nameFor(post)||post['搜索词']||post['帖子作者']||'笔记';
  card.append(el('strong','',content.slice(0,40)),el('small','',message));
  return card;
}
export function metadata(fields,label='查看字段与 Path') {
  const box=el('details','metadata');
  const summary=el('summary','',label);
  const content=el('dl');
  box.append(summary,content);
  box.ontoggle=()=>{
    if (box.open && !content.childElementCount) {
      for (const [key,val] of Object.entries(fields)) if (val) content.append(el('dt','',key),el('dd','',val));
    }
  };
  return box;
}
