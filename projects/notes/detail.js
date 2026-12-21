import {el,button,icon,stat,avatar,picture,mediaURL,nameFor,fallback,metadata} from './ui.js';

function richText(value) {
  const p=el('div','body');
  for (const part of (value||'').split(/(#[^\s#]+|@[^\s@]+)/g)) {
    if (/^[#@]/.test(part)) p.append(el('span','topic',part));
    else p.append(document.createTextNode(part));
  }
  return p;
}
function comment(row) {
  const wrap=el('article','comment');
  const content=el('div','comment-body');
  const by=el('div','byline',row['作者']||'匿名用户');
  if (row['作者标识']==='作者') by.append(el('span','writer','作者'));
  const text=richText(row['正文']);
  const meta=el('div','c-info');
  meta.append(el('span','',row['发布时间']),stat('heart',row['点赞']||'赞'),stat('chat',row['回复数']||'回复'));
  content.append(by,text);
  if (row['评论图片']) content.append(picture(row['评论图片'],'评论配图'));
  const extra=metadata(row,'评论字段与 Path');
  const info=button('inspect','查看评论字段与 Path',()=>{extra.open=!extra.open;},'info',true);
  by.append(info);
  content.append(meta,extra);
  wrap.append(avatar(row['作者'],row['评论头像']),content);
  return wrap;
}
function threadView(thread) {
  const block=el('section','thread');
  if (thread.row) block.append(comment(thread.row));
  else block.append(el('div','orphan','以下为已采回复，主评论不在当前结果中'));
  const replies=thread.replies;
  if (!replies.length) return block;
  const group=el('div','replies');
  const draw=all=>{
    group.replaceChildren(...replies.slice(0,all?undefined:2).map(r=>comment(r)));
    if (replies.length>2) group.append(button('more',all?'收起回复':'展开其余 '+(replies.length-2)+' 条回复',()=>draw(!all)));
  };
  draw(false);
  block.append(group);
  return block;
}
function drawComments(item) {
  const {comments,threads,post}=item;
  const box=el('div','comments');
  const total=post['评论总数'];
  const stats=el('div','summary',total?'共 '+total+' 条评论':'帖子评论');
  stats.append(el('span','', '已采 '+comments.length+' 条 · '+comments.filter(c=>c['层级']==='回复').length+' 条回复'));
  box.append(stats);
  if (!comments.length) {
    box.append(el('p','empty-note',post['采集状态']==='仅列表'?'只有列表快照，尚未采集这篇帖子的详情和评论。':
      total==='0'?'原帖暂无评论。':'当前结果未包含评论。可检查筛选条件或重新采集。'));
  }
  let offset=0;
  const append=()=>{
    box.querySelector('.next-threads')?.remove();
    for (const t of threads.slice(offset,offset+20)) box.append(threadView(t));
    offset+=20;
    if (offset<threads.length) box.append(button('next-threads','查看更多已采评论',append,'down'));
  };
  append();
  return box;
}

function drawGallery(post,index) {
  const gallery=el('div','gallery');
  const urls=[...new Set((post['图片列表']||'').split('\n').map(mediaURL).filter(Boolean))];
  const cover=mediaURL(post['封面']);
  if (!urls.length && cover) urls.push(cover);
  let pos=0;
  const show=current=>{
    pos=urls.length?(current+urls.length)%urls.length:0;
    const missing=fallback(post,index,'图片暂不可用');
    const url=urls[pos];
    gallery.replaceChildren(missing);
    if (url) {
      const fail=()=>{
        if (cover && cover!==url && gallery.contains(missing)) gallery.append(picture(cover,'帖子封面',null,true));
      };
      gallery.append(picture(url,'帖子图片 '+(pos+1),fail,true));
    }
    if (post['类型']==='视频') {
      const t=el('span','video-tag');
      t.append(icon('play'),document.createTextNode('视频封面'));
      gallery.append(t);
    }
    if (urls.length>1) {
      gallery.append(button('arrow prev','上一张图片',()=>show(pos-1),'left',true),
        button('arrow next','下一张图片',()=>show(pos+1),'right',true),
        el('span','counter',(pos+1)+' / '+urls.length));
      const dots=el('div','dots');
      urls.forEach((_,i)=>dots.append(button(i===pos?'active':'','第 '+(i+1)+' 张',()=>show(i),'',true)));
      gallery.append(dots);
    }
  };
  show(0);
  return gallery;
}

export function openDetail(host,items,start) {
  const dialog=el('dialog','lightbox');
  const maskClose=button('round close','关闭详情',()=>dialog.close(),'close',true);
  dialog.onclose=()=>dialog.remove();
  dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
  let current=start;
  function show(index) {
    current=index;
    const item=items[index],post=item.post;
    const layout=el('section','detail');
    const side=el('section','side');
    const header=el('div','authorbar');
    const who=post['帖子作者']||'作者未采集';
    header.append(avatar(who,post['作者头像']),el('b','',who));
    if (/^[\w-]{6,80}$/.test(item.id)) {
      const a=el('a','original','查看原帖');
      a.href='https://www.xiaohongshu.com/explore/'+encodeURIComponent(item.id);
      a.target='_blank';
      a.rel='noopener noreferrer';
      a.append(icon('pop'));
      header.append(a);
    }
    const scroller=el('div','scroller');
    const article=el('article','note');
    if (post['采集状态']==='仅列表') article.append(el('p','partial','仅采到列表卡片，未保存详情和评论'));
    if (post['采集状态']==='历史评论') article.append(el('p','partial','这是旧版评论数据，没有保存完整帖子详情'));
    if (post['采集状态']==='历史片段') article.append(el('p','partial','从历史 DOM 片段恢复，正文和评论可能不完整'));
    if (post['帖子标题']) article.append(el('h2','',post['帖子标题']));
    if (post['帖子正文']) article.append(richText(post['帖子正文']));
    if (!nameFor(post) && post['采集状态']!=='已读详情') article.append(el('p','empty-note','未保存帖子正文'));
    const date=el('div','date',post['发布时间']||'');
    date.append(metadata(post,'帖子字段与 Path'));
    article.append(date);
    const comments=drawComments(item);
    scroller.append(article,comments);
    const bar=el('footer','interact');
    const jump=button('jump','帖子评论',()=>comments.scrollIntoView({block:'start'}));
    jump.replaceChildren(stat('chat',post['评论总数']||'评论'));
    bar.append(stat('heart',post['点赞']||'点赞'),stat('star',post['收藏']||'收藏'),jump);
    const pager=el('div','pager');
    const prev=button('round','上一篇帖子',()=>show(index-1),'left',true);
    const next=button('round','下一篇帖子',()=>show(index+1),'right',true);
    prev.disabled=!index;
    next.disabled=index===items.length-1;
    pager.append(prev,el('span','',(index+1)+' / '+items.length),next);
    bar.append(pager);
    side.append(header,scroller,bar);
    layout.append(drawGallery(post,index),side);
    dialog.replaceChildren(layout,maskClose);
    dialog.setAttribute('aria-label',post['帖子标题']||'帖子详情');
    dialog.scrollTop=0;
    layout.scrollTop=0;
    maskClose.focus({preventScroll:true});
  }
  dialog.onkeydown=e=>{
    if (e.key==='ArrowLeft' && current>0) show(current-1);
    if (e.key==='ArrowRight' && current<items.length-1) show(current+1);
  };
  show(start);
  host.append(dialog);
  dialog.showModal();
}
