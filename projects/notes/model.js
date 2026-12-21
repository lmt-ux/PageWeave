// Notes live independently of filtered comments. Older runs only have comment rows.
export function mergePost(prev,post) {
  if (!prev) return {...post};
  const [older,newer]=prev['详情Path'] && !post['详情Path']?[post,prev]:[prev,post];
  const merged={...older};
  for (const [k,v] of Object.entries(newer)) if (v || !(k in merged)) merged[k]=v;
  merged['搜索词']=[...new Set([prev['搜索词'],post['搜索词']].filter(Boolean).flatMap(s=>s.split('、')))].join('、');
  return merged;
}
export function organize({posts=[],rows=[]}) {
  const map=new Map();
  function add(post) {
    const id=post['帖子ID']||post['帖子链接'];
    if (!id) return;
    if (!map.has(id)) map.set(id,{id,post:null,comments:[],threads:[]});
    const item=map.get(id);
    item.post=mergePost(item.post,post);
    return item;
  }
  for (const post of posts) add(post);
  for (const row of rows) {
    const preview=row['层级']==='帖子';
    const key=row['帖子ID']||row['帖子链接'];
    const item=map.get(key)||add(preview?{...row,'帖子标题':row['帖子标题']||row['正文'],'帖子作者':row['帖子作者']||row['作者'],'采集状态':'仅列表'}:{
      '帖子ID':row['帖子ID'],'帖子链接':row['帖子链接'],'帖子标题':row['帖子标题'],'帖子作者':row['帖子作者'],
      '帖子Path':row['帖子Path'],'搜索词':row['搜索词'],'采集状态':'历史评论'
    });
    if (item && !preview) item.comments.push(row);
  }
  const list=[...map.values()];
  for (const item of list) {
    const parent=new Map();
    for (const row of item.comments) {
      if (row['层级']==='回复') continue;
      const thread={row,replies:[]};
      item.threads.push(thread);
      if (row['评论ID']) parent.set('id:'+row['评论ID'],thread);
      if (row['评论Path']) parent.set('path:'+row['评论Path'],thread);
    }
    for (const row of item.comments) {
      if (row['层级']!=='回复') continue;
      const k=row['主评论ID']?'id:'+row['主评论ID']:row['主评论Path']?'path:'+row['主评论Path']:'';
      let thread=k && parent.get(k);
      if (!thread) {
        thread={row:null,replies:[]};
        item.threads.push(thread);
        if (k) parent.set(k,thread);
      }
      thread.replies.push(row);
    }
  }
  return list;
}
