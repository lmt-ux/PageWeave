import { documentAt, permittedResponse } from '../services/traceScope.js';
import { actionsFor, matchAction } from '../services/trace.js';
import { sampleFromEntry, samplePolicy } from '../services/response.js';
import { networkRecord } from '../services/network.js';

// The DevTools panel retains the HAR handles. Only selected fields cross the
// extension message boundary, and only inside a manual recording interval.
export function recordingBridge(repo,tabId) {
  const enabled=document.getElementById('linkRecording');
  const samples=document.getElementById('sampleResponses');
  const status=document.getElementById('traceStatus');
  let queue=[], timer, chain=Promise.resolve(), saved=0, sampled=0, pending=0, failed=0;
  function update() {
    samples.disabled=!enabled.checked;
    if (!enabled.checked) samples.checked=false;
    status.textContent=enabled.checked ?
      '仅手动录制期间 · 已关联 '+saved+' 条请求 · '+sampled+' 份样本'+
      (pending?' · 待处理 '+pending:'') + (failed?' · 未写入 '+failed:'') : '自动关联已关闭';
    status.classList.toggle('bad',failed>0);
    document.getElementById('sampleHelp').hidden=!samples.checked;
  }
  enabled.onchange=samples.onchange=update;
  update();

  async function process(items) {
    const key='recording:'+tabId;
    const id=(await chrome.storage.session.get(key))[key];
    if (!id) return;
    const session=await repo.get(id);
    if (!session?.segments?.length) return;
    const events=new Map();
    const results=[];
    for (const item of items) {
      const row=networkRecord(item.row);
      const doc=documentAt(session,tabId,row.at);
      if (!doc) continue;
      let state=samplePolicy(row);
      if (!state && (!item.sample || !samples.checked)) state='off';
      if (!state && !permittedResponse(session,doc,row)) state='scope';
      const win=session.segments.find(s=>s.id===doc.segmentId)?.windows.find(w=>w.id===doc.windowId);
      if (!state && win?.endedAt && item.completed>win.endedAt) state='stopped';
      if (!state && doc.sampleCount>=150) state='quota';
      if (!state) {
        if (!events.has(doc.id)) events.set(doc.id,actionsFor(await repo.events(doc.id,400),doc.url));
        if (!matchAction(events.get(doc.id),row).actionId) state='unlinked';
      }
      results.push({row,doc,entry:item.entry,state});
    }
    if (!results.length) return;
    for (let i=0;i<results.length;i+=6) {
      await Promise.all(results.slice(i,i+6).map(async item=>{
        item.row.response=item.state ? {state:item.state} : samples.checked ?
          await sampleFromEntry(item.entry,item.row) : {state:'off'};
      }));
    }
    const reply=await chrome.runtime.sendMessage({type:'traceBatch',tabId,id,
      records:results.map(({row,doc})=>({pageId:doc.id,windowId:doc.windowId,row}))});
    if (!reply?.ok) throw new Error(reply?.error || '操作关联未能写入');
    saved+=reply.data.saved;
    sampled+=reply.data.sampled;
    failed+=results.length-reply.data.saved;
  }
  function flush() {
    clearTimeout(timer);
    timer=null;
    if (!queue.length) return;
    const batch=queue;
    queue=[];
    chain=chain.then(()=>process(batch)).catch(error=>{
      failed+=batch.length;
      status.title=error.message;
    }).finally(()=>{pending-=batch.length;update();});
  }
  function capture(row,entry) {
    if (!enabled.checked) return;
    if (pending>=500) {failed++;update();return;}
    pending++;
    queue.push({row,entry,sample:samples.checked,completed:Date.now()});
    if (queue.length>=50) flush();
    else if (!timer) timer=setTimeout(flush,240);
    update();
  }
  return { capture,flush };
}
