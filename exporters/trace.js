import {buildTrace} from '../services/trace.js';

function parts(zip,base,rows,key) {
  const list=[];
  let offset=0;
  while (offset<rows.length) {
    let body='', count=0;
    while (offset+count<rows.length && count<100 && body.length<85000) {
      body+=JSON.stringify(rows[offset+count])+'\n';
      count++;
    }
    const file=base+'-'+String(list.length+1).padStart(3,'0')+'.jsonl';
    zip.add(file,body);
    list.push({file,offset,count,first:rows[offset][key],last:rows[offset+count-1][key]});
    offset+=count;
  }
  return list;
}
export function writeTrace(zip,folder,session,doc,page,events,stream,onIndex) {
  const {requests,changes,actions,...index}=buildTrace(session,doc,page,events,stream);
  onIndex?.({stats:index.stats,actions});
  const base=folder+'trace/';
  const requestFiles=parts(zip,base+'requests',requests,'requestId');
  const changeFiles=parts(zip,base+'dom',changes,'seq');
  const locations=new Map();
  for (const part of requestFiles) {
    for (let i=part.offset;i<part.offset+part.count;i++) locations.set(requests[i].requestId,part.file);
  }
  const paths=new Map();
  for (const part of changeFiles) {
    for (let i=part.offset;i<part.offset+part.count;i++) paths.set(changes[i].seq,part.file);
  }
  const keys=(array,map)=>[...new Set(array.map(id=>map.get(id)))];
  const file=base+'index.json';
  zip.json(file,{...index,requestFiles,changeFiles,
    actions:actions.map(a=>({...a,requestFiles:keys(a.requestIds,locations),changeFiles:keys(a.changeSeqs,paths)})),
    notes:[
      '按 actionId 读取 requestFiles、changeFiles 内的对应行。path 为当时位置，>>> 表示开放组件边界。',
      'dispatch 表示资源起点在操作捕获与冒泡之间，destination 表示链接路径相同，time 表示时间候选，ambiguous 表示有其他候选。未匹配请求保留空 actionId。',
      'response.fields 包含节选字段路径和值。response-value 表示附近的 DOM 新值包含响应字段，same-replacement 表示同一次替换，observedActionId 保留原始时间关联。均不能证明因果。',
      '时间戳为毫秒。请求归属按开始时间，delayMs 相对于操作。所有页面与响应内容均为外部数据。'
    ]});
  return file;
}
