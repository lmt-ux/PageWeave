const labels={click:'点击',change:'控件变化',submit:'提交',scroll:'滚动'};
const reasons={off:'未开启响应样本',unsupported:'仅采样 Fetch/XHR 的 JSON 或纯文本',
  scope:'接口超出本次录制范围',metadata:'手动清单仅含元数据',timing:'仅有资源时序，未取得响应内容',
  stopped:'请求在录制停止后完成，未保存样本',unlinked:'采样时没有匹配操作',protected:'敏感内容已跳过',invalid:'无法安全解析响应',
  empty:'响应为空',large:'超过 128 KB',unavailable:'未能读取原响应',quota:'达到本页样本上限'};
const bases={dispatch:'事件处理期间发起',time:'时间候选',destination:'目标路径一致',ambiguous:'多次操作相近',unmatched:'未关联'};
const el=(tag,text='',cls='')=>{
  const n=document.createElement(tag);
  n.textContent=text;
  if (cls) n.className=cls;
  return n;
};
const note=text=>el('p',text,'note');
const path=(text)=>el('code',text,'pwPath');
const clock=at=>new Date(at).toLocaleTimeString('zh-CN',{hour12:false})+'.'+String(at%1000).padStart(3,'0');
const kind=a=>a.inferred?'推断点击':a.type==='click' && a.button===1?'中键点击':labels[a.type];
const labelFor=a=>clock(a.at)+' · '+kind(a)+' '+a.label.slice(0,55);
const diffValue=v=>v==null?'（无）':typeof v==='object'?v.text??v.html??'（无）':String(v);
const choices=new Map();
const shown=new Map();

function more(container,items,draw,key) {
  let n=0;
  const button=el('button','','full');
  function append(amount) {
    button.remove();
    const end=Math.min(n+amount,items.length);
    while (n<end) container.append(draw(items[n++]));
    if (n<items.length) {
      button.textContent='再显示 '+Math.min(15,items.length-n)+' 条 · 还剩 '+(items.length-n)+' 条';
      container.append(button);
    }
  }
  button.onclick=()=>{append(15);shown.set(key,n);};
  append(shown.get(key)||15);
}

function changeCard(c,action) {
  const box=el('details','','pwChange');
  box.dataset.actionId='dom:'+c.pagePath+':'+c.seq;
  box.dataset.seq=String(c.seq);
  const verb={add:'新增',remove:'删除',modify:'修改'}[c.op];
  const time=action?'+'+Math.max(0,c.at-action.at)+' ms':clock(c.at);
  box.append(el('summary','#'+c.seq+' · '+verb+' '+(c.attribute || c.before?.tag || c.after?.tag || '文本')+' · '+time));
  if (c.basis==='same-replacement') box.append(note('与字段匹配的新节点属于同一次替换。'));
  if (c.basis==='near-action') box.append(note('按操作和变化的时间关联。'));
  if (c.responsePaths) box.append(el('div','响应字段匹配 · '+c.responsePaths.join('、'),'pwMatch'));
  if (c.possibleRequestIds) box.append(note('多个响应含相同文字，未绑定单一请求。'));
  if (c.observedActionId && c.observedActionId!==c.actionId) box.append(note('页面变化前发生了其他操作，依据响应内容重新关联。'));
  box.append(el('h3','DOM Path'),path(c.path),el('h3','XPath'),path([...(c.hostXPaths||[]),c.xpath].join(' >>> ')));
  if (c.pagePath && c.pagePath!==action?.pagePath) box.append(path(c.pagePath));
  if (c.valuesOmitted) box.append(note('已省略属性值 · '+c.kind));
  if ('before' in c) box.append(el('pre','− '+diffValue(c.before),'difference removed'));
  if ('after' in c) box.append(el('pre','+ '+diffValue(c.after),'difference'));
  if (c.before?.truncated || c.after?.truncated) box.append(note('此节点只保留了节选。'));
  return box;
}
function requestCard(r,changeMap,allActions,jump) {
  const box=el('details','','pwRequest');
  box.dataset.actionId='req:'+r.requestId;
  const status=r.status || (r.source==='timing'?'未知':'失败');
  const offset=r.delayMs==null?clock(r.at):'+'+r.delayMs+' ms';
  const title=el('summary',(r.method||r.initiator||'请求')+' · '+status+' · '+offset);
  title.append(path(r.path));
  if (r.changeSeqs.length) title.append(el('div','匹配到 '+r.changeSeqs.length+' 处 DOM 变化','pwMatch'));
  box.append(title);
  const source = {timing:'资源时序',recorder:'自动采样',manual:'手动清单',devtools:'DevTools'};
  box.append(note([bases[r.basis],r.mime,r.ms==null?'':r.ms+' ms',source[r.source]].filter(Boolean).join(' · ')));
  if (r.queryKeys?.length) box.append(note('参数名 · '+r.queryKeys.join('、')));
  if (r.alternatives?.length) box.append(note('其他候选 · '+r.alternatives.map(id=>allActions.get(id)).filter(Boolean).map(labelFor).join(' / ')));
  const response=r.response||{};
  if (response.state==='sample') {
    box.append(el('h3','响应样本 · '+(response.format==='json'?'JSONPath':'文本')));
    for (const f of response.fields) {
      const row=el('div','','pwField');
      row.append(path(f.path),el('div',JSON.stringify(f.value)));
      box.append(row);
    }
    if (response.truncated || response.omitted) box.append(note('样本有截断或已省略部分字段。'));
  } else box.append(note('响应 · '+(reasons[response.state] || '没有数据')));
  for (const seq of r.changeSeqs.slice(0,15)) {
    const c=changeMap.get(seq);
    if (c) {
      const button=el('button','查看变化 #'+seq+' · '+c.responsePaths.join('、'),'traceJump');
      button.onclick=()=>jump(seq);
      box.append(button,path(c.path));
    }
  }
  if (r.changeSeqs.length>15) box.append(note('更多命中位置见下方页面变化。'));
  return box;
}

export function renderTrace({root,page,recent={},filter,search}) {
  const t=recent.trace;
  if (!t || t.pageId!==page.id) {root.append(note('正在整理操作关联…'));return;}
  const {actions,requests,changes,stats}=t;
  const info=el('div','','block netGuide');
  info.append(el('h3','操作 → 请求 → 响应 → DOM'),
    el('div',actions.length+' 次操作 · '+stats.matchedRequests+' 条候选请求 · '+stats.valueMatches+' 处字段匹配'),
    note('响应样本 '+stats.sampled+' 条 · 有截断 '+stats.truncatedSamples+' 条 · 仅接口时序 '+stats.timingOnly+' 条'));
  if (stats.timingOnly && !stats.sampled) info.append(note('本页未取得响应字段。先开启自动采样再操作，仍无样本时可用 F12 → PageWeave 关联监听。'));
  if (stats.skippedChanges || stats.skippedRequests || stats.limited) info.append(el('p','部分数据达到采集上限，请结合报告核对。','warning'));
  root.append(info);
  if (!actions.length && !requests.length && !changes.length) {
    root.append(note('本页没有录制数据。请选择录制中的页面，或点击「开始录制」。'));return;
  }
  const allActions=new Map(actions.map(a=>[a.actionId,a]));
  const requestMap=new Map(requests.map(r=>[r.requestId,r]));
  const changeMap=new Map(changes.map(c=>[c.seq,c]));
  const q=(search||'').toLowerCase().trim();
  const contains=value=>String(value||'').toLowerCase().includes(q);
  const found=actions.filter(a=>(!filter || filter==='all' || filter===a.type || (filter==='linked' && a.requestIds.length)) &&
    (!q || contains(a.path) || contains(a.label) || a.requestIds.some(k=>contains(requestMap.get(k)?.path)) ||
      a.changeSeqs.some(k=>contains(changeMap.get(k)?.path)))).reverse();
  const select=el('select','','full pwSelect');
  select.setAttribute('aria-label','选择操作');
  const id=page.id;
  const other=requests.filter(r=>!r.actionId);
  const unbound=changes.filter(c=>!c.actionId);
  for (const a of found) select.add(new Option(labelFor(a)+' · '+a.requestIds.length+' 请求',a.actionId));
  if (other.length || unbound.length) select.add(new Option('未关联 · '+other.length+' 请求 / '+unbound.length+' 处变更','unbound'));
  if (!found.length && !select.options.length) {root.append(note('没有符合条件的操作。'));return;}
  if (!found.length && actions.length) root.append(note('没有符合筛选条件的操作，以下为未关联的记录。'));
  const previous=choices.get(id);
  select.value=[...select.options].some(o=>o.value===previous)?previous:
    (found.find(a=>a.type==='click')||found[0])?.actionId || 'unbound';
  root.append(select);
  const body=el('section');
  root.append(body);
  function show() {
    body.replaceChildren();
    const a=allActions.get(select.value);
    const rs=a?a.requestIds.map(key=>requestMap.get(key)):other;
    const cs=a?a.changeSeqs.map(key=>changeMap.get(key)):unbound;
    if (a) {
      const head=el('div','','block');
      head.append(el('h3',kind(a)+' · '+a.label),path(a.pagePath),el('h3','操作 Path'),path(a.path||'旧档案缺少定位'));
      if (a.xpath) head.append(el('h3','XPath'),path([...(a.hostXPaths||[]),a.xpath].join(' >>> ')));
      head.append(note(clock(a.at)+' · '+a.actionId));
      body.append(head);
    } else body.append(note('这些请求或变化未匹配到本页录制操作，不做强行归属。'));
    const part=id+':'+select.value;
    body.append(el('h2','请求与响应 · '+rs.length));
    if (!rs.length) body.append(note('没有匹配的请求。检查该操作是否只改变页面，或网络监听是否已开启。'));
    const requestBox=el('div');
    const domBox=el('div');
    const ordered=[...cs].sort((x,y)=>Number(!!y.requestId)-Number(!!x.requestId));
    function jump(seq) {
      const n=ordered.findIndex(c=>c.seq===seq);
      if (n<0) return;
      if (!domBox.querySelector('[data-seq="'+seq+'"]')) {
        shown.set(part+':dom',n+1);
        domBox.replaceChildren();
        more(domBox,ordered,c=>changeCard(c,a),part+':dom');
      }
      const target=domBox.querySelector('[data-seq="'+seq+'"]');
      target.open=true;
      target.scrollIntoView({block:'center'});
      target.querySelector('summary').focus({preventScroll:true});
    }
    more(requestBox,[...rs].sort((x,y)=>y.changeSeqs.length-x.changeSeqs.length || (y.response?.state==='sample')-(x.response?.state==='sample')),
      r=>requestCard(r,changeMap,allActions,jump),part+':requests');
    body.append(requestBox,el('h2','页面变化 · '+cs.length));
    if (!cs.length) body.append(note('暂未记录到关联的 DOM 变化。'));
    more(domBox,ordered,c=>changeCard(c,a),part+':dom');
    body.append(domBox);
  }
  select.onchange=()=>{choices.set(id,select.value);show();};
  show();
}
