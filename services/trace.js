import { networkRecord } from './network.js';
import { documentAt } from './traceScope.js';

const actionTypes = new Set(['click','change','submit','scroll']);
const normalize = text=>String(text).normalize('NFC').replace(/\s+/gu,' ').trim();
const apiTypes = new Set(['xmlhttprequest','fetch','beacon']);
const pathFor = target=>target?.path || [...(target?.hosts||[]),target?.selector].filter(Boolean).join(' >>> ');
const maxDelay = 2500;

export function actionsFor(events,pagePath) {
  const ends=new Map(events.filter(e=>e.type==='result' && e.dispatchEnd).map(e=>[e.actionId,e.dispatchEnd]));
  return events.filter(e=>e.actionId && actionTypes.has(e.type)).map(e=>{
    const t=e.target || e.location || {};
    return {
      actionId:e.actionId, type:e.type, at:e.at, inferred:e.inferred, via:e.via, button:e.button, pagePath:e.pagePath || e.before?.url || pagePath,
      label:t.label || t.tag || e.container || '', path:pathFor(t) || e.container || '',
      selector:t.selector, xpath:t.xpath, hosts:t.hosts || [], hostXPaths:t.hostXPaths || [],
      dispatchStart:e.dispatchStart,dispatchEnd:ends.get(e.actionId),destination:e.destination || '', requestIds:[], changeSeqs:[]
    };
  }).sort((a,b)=>a.at-b.at);
}

function upperBound(list,time) {
  let low=0,high=list.length;
  while (low<high) {
    const mid=(low+high)>>>1;
    if (list[mid].at<=time) low=mid+1;
    else high=mid;
  }
  return low;
}
export function matchAction(actions,request) {
  const candidates=[];
  const start=request.resourceAt??request.at;
  for (let i=upperBound(actions,start+1)-1;i>=0;i--) {
    const a=actions[i], delay=start-a.at;
    if (delay<0 && (a.dispatchStart==null || start<a.dispatchStart-1)) continue;
    if (delay>maxDelay) break;
    if (a.type==='scroll' && delay>700) continue;
    candidates.push(a);
  }
  if (!candidates.length) return {actionId:null,basis:'unmatched'};
  const dispatch=candidates.filter(a=>request.resourceAt!=null &&
    request.resourceAt>=a.dispatchStart && request.resourceAt<=a.dispatchEnd);
  if (dispatch.length===1) return {actionId:dispatch[0].actionId,delayMs:Math.max(0,Math.round(start-dispatch[0].at)),
    basis:'dispatch',alternatives:[]};
  const direct=candidates.filter(a=>a.destination && a.destination===request.path);
  const latest=candidates[0];
  const match=direct[0] || latest;
  const alternatives=(direct.length ? direct : candidates).filter(a=>a!==match && match.at-a.at<=350);
  return {
    actionId:match.actionId, delayMs:Math.max(0,Math.round(start-match.at)),
    basis:direct.length===1?'destination':alternatives.length?'ambiguous':'time',
    alternatives:alternatives.slice(0,5).map(a=>a.actionId)
  };
}

function requestsFor(session,doc,page,stream) {
  const rows=[], seen=new Set(), byPath=new Map();
  const tabId=session.tracks?.[doc.trackId]?.tabId;
  function add(row) {
    if (seen.has(row.requestId)) return;
    seen.add(row.requestId);
    rows.push(row);
    if(!byPath.has(row.path)) byPath.set(row.path,[]);
    byPath.get(row.path).push(row);
  }
  for (const part of stream) {
    if (part.type!=='trace') continue;
    for (const record of part.rows) add({...record,source:record.source || 'devtools'});
  }
  for (const part of stream) {
    if (part.type!=='network') continue;
    for (const row of part.rows) {
      if (documentAt(session,tabId,row.at)?.id!==doc.id) continue;
      add({...networkRecord(row),requestId:row.requestId || 'manual-'+row.id,source:'manual',response:{state:'metadata'}});
    }
  }
  // Pair at most one resource timing with each HAR row, including repeated paths.
  const paired=new Set();
  for (const [idx,e] of (page.assets?.entries || []).entries()) {
    if (!e.at || documentAt(session,tabId,e.at)?.id!==doc.id) continue;
    let best=null, delta=81;
    for (const r of byPath.get(e.path)||[]) {
      if (paired.has(r.requestId) || r.method==='OPTIONS' || r.source==='timing') continue;
      const difference=Math.abs(r.at-e.at);
      if (difference<delta) { best=r;delta=difference; }
    }
    if (best) {
      paired.add(best.requestId);
      best.resourceAt=e.at;
      continue;
    }
    add({ requestId:'resource-'+idx, resourceAt:e.at, at:e.at, path:e.path, status:e.status, ms:e.durationMs,
      bytes:e.transferBytes, initiator:e.type, category:apiTypes.has(e.type)?'fetch':e.type,
      source:'timing',response:{state:'timing'} });
  }
  return rows.sort((a,b)=>a.at-b.at);
}

function textAfter(change) {
  if (change.op==='remove' || change.after==null) return '';
  if (change.attribute && !['#text','title','alt','aria-label'].includes(change.attribute)) return '';
  const value=change.after;
  const text=typeof value==='object' ? value.text ?? value.html ?? '' : value;
  return normalize(String(text).replace(/<[^>]+>/g,' ').replaceAll('&lt;','<').replaceAll('&gt;','>')
    .replaceAll('&quot;','"').replaceAll('&amp;','&'));
}
function evidenceFields(row) {
  return (row.response?.fields||[]).filter(({value})=>typeof value==='string' &&
    !value.endsWith('…') && !value.includes('[redacted]') &&
    (value.length>=4 || /[\u3400-\u9fff]{2}/.test(value)) && !/^\d+$/.test(value) &&
    !/^(true|false|null|success|undefined|none|成功|确定|取消)$/i.test(value));
}
function linkValues(changes,requests) {
  const responses=requests.filter(r=>r.actionId && r.response?.state==='sample').map(r=>({
    at:r.at+(r.ms||0),r,fields:evidenceFields(r)
  })).filter(x=>x.fields.length).sort((a,b)=>a.at-b.at);
  if (!responses.length) return;
  for (const c of changes) {
    const stop=upperBound(responses,c.at+80);
    if (!stop || responses[stop-1].at<c.at-2000) continue;
    const text=textAfter(c);
    if (!text) continue;
    const matches=[];
    for (let j=stop-1;j>=0 && responses[j].at>=c.at-2000;j--) {
      const {r,fields}=responses[j];
      if (c.at<r.at) continue;
      const paths=fields.filter(f=>text.includes(normalize(f.value)) &&
        !(typeof c.before==='string' && normalize(c.before).includes(normalize(f.value)))).map(f=>f.path);
      if (paths.length) matches.push({r,paths});
    }
    if (matches.length===1) {
      const {r,paths}=matches[0];
      c.requestId=r.requestId;
      c.responsePaths=paths;
      c.basis='response-value';
      c.actionId=r.actionId;
      r.changeSeqs.push(c.seq);
    } else if (matches.length>1) {
      c.possibleRequestIds=matches.slice(0,5).map(({r})=>r.requestId);
      c.basis='ambiguous-value';
    }
  }
}

export function buildTrace(session,doc,page,events,stream) {
  const actions=actionsFor(events,page.url);
  const byId=new Map(actions.map(a=>[a.actionId,a]));
  const requests=requestsFor(session,doc,page,stream);
  const changes=[];
  for (const part of stream) {
    if (part.type!=='changes') continue;
    for (const c of part.changes) changes.push({...c,observedActionId:c.actionId || null,
      actionId:byId.has(c.actionId)?c.actionId:null,basis:c.actionId?'near-action':'unmatched'});
  }
  for (const row of requests) {
    Object.assign(row,matchAction(actions,row),{changeSeqs:[]});
    byId.get(row.actionId)?.requestIds.push(row.requestId);
  }
  linkValues(changes,requests);
  // A single childList replacement may emit both a removal and an addition.
  // Reassign sibling records only if the matched additions agree on the action.
  const replacements=new Map();
  for (const c of changes) {
    if (!c.replacement || !c.requestId) continue;
    const prev=replacements.get(c.replacement);
    replacements.set(c.replacement,prev===undefined || prev===c.actionId ? c.actionId : null);
  }
  for (const c of changes) {
    const replacement=replacements.get(c.replacement);
    if (replacement && !c.requestId && c.op==='remove') {
      c.actionId=replacement;
      c.basis='same-replacement';
    }
    byId.get(c.actionId)?.changeSeqs.push(c.seq);
  }
  return {schema:1,pageId:page.id,windowId:doc.windowId,trackId:doc.trackId,pagePath:page.url,
    actions,requests,changes,
    stats:{actions:actions.length,requests:requests.length,changes:changes.length,
      matchedRequests:requests.filter(r=>r.actionId).length, matchedChanges:changes.filter(c=>c.actionId).length,
      sampled:requests.filter(r=>r.response?.state==='sample').length,
      timingOnly:requests.filter(r=>r.category==='fetch' && r.source==='timing').length,
      truncatedSamples:requests.filter(r=>r.response?.truncated).length,
      valueMatches:changes.filter(c=>c.requestId).length, skippedChanges:doc.skippedChanges||0,
      skippedRequests:doc.traceSkipped||0,limited:!!session.logLimited}};
}
