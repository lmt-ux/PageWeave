import { acceptWebpage, forgetWebpage, openWebpage, pageName, sameWebpage } from './webpage.js';
import { documentAt, permittedResponse } from './traceScope.js';
import { networkRecord } from './network.js';
import { sampleBody, sampleLimit, samplePolicy } from './response.js';
import { installMainWorldTap } from '../projects/networkTap.js';
import { acquireSlot, keyframes } from './frames.js';
import { siteScope, accessRequest, allowedOrigin } from './scope.js';
import '../collectors/privacy.js';
import { currentSegment, startWindow, closeWindow } from './recording.js';
const scripts = [
  'collectors/privacy.js', 'collectors/dom.js', 'collectors/quality.js',
  'collectors/lists.js', 'collectors/resources.js', 'collectors/components.js', 'collectors/snapshot.js',
  'collectors/journal.js', 'collectors/interactions.js', 'collectors/recorder.js'
];
const key = tabId => 'recording:' + tabId;
const childKey = id => 'opener:' + id;
const store = chrome.storage.session;
const scrub = globalThis.PageWeave.privacy.scrub;
async function value(name) { return (await store.get(name))[name]; }

function originOf(url) {
  try {
    const parsed = new URL(url);
    if (['http:', 'https:'].includes(parsed.protocol)) return parsed.origin;
  } catch { /* Restricted or inaccessible page. */ }
  return null;
}

function openTracks(session) {
  return Object.values(session.tracks || {}).filter(track => !track.closedAt);
}

function trackFor(session, tabId) {
  return openTracks(session).find(track => track.tabId === tabId);
}

function createTrack(session, tabId, from = null, kind = 'start') {
  const id = 'tab-' + (Object.keys(session.tracks).length + 1);
  const track = { id, tabId, from, kind, joinedAt: Date.now() };
  session.tracks[id] = track;
  return track;
}

export class CaptureService {
  constructor(repository) { this.repository = repository; }

  async current(tabId) {
    const id = await value(key(tabId));
    if (!id) return null;
    const session = await this.repository.get(id);
    return session?.running && trackFor(session, tabId) ? session : null;
  }

  notify(id, focus = false, error = '') {
    return store.set({ update: { id, focus, error, nonce: crypto.randomUUID() },
      ...(focus ? { selected: id, notice: error } : {}) });
  }

  async badge(tabId, active) {
    try {
      await chrome.action.setBadgeText({ tabId, text: active ? 'REC' : '' });
      if (active) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#b73930' });
    } catch { /* tab closed */ }
  }

  async noteChild(tab) {
    const session = await this.current(tab.openerTabId);
    if (!session?.windowId || session.scope==='single') return;
    const opener = trackFor(session, tab.openerTabId);
    if (opener.windowId !== session.windowId || await value(key(tab.id))) return;
    const known = await value(childKey(tab.id));
    if (known?.windowId !== session.windowId) {
      await store.set({ [childKey(tab.id)]: {
        sessionId: session.id, windowId: session.windowId, from: opener.pageId || session.pageId, at: Date.now()
      } });
    }
    if (tab.status === 'complete' && tab.url !== 'about:blank') await this.continueTab(tab);
  }

  async documentReady(tabId) {
    const parent = await value(childKey(tabId));
    const session = await this.current(tabId);
    if (!parent && !session?.windowId) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url && tab.status === 'loading' && originOf(tab.url)) await this.continueTab(tab);
  }

  async joinNext(id) {
    const session = await this.repository.get(id);
    if (!session?.running) throw new Error('请先开始采集');
    if (!session.windowId) throw new Error('请先开始录制');
    await store.set({ joinNext: { windowId: session.windowId, sessionId: id, from: session.pageId, at: Date.now() } });
  }

  async actionClicked(tab) {
    const choice = await value('joinNext');
    if (choice && Date.now() - choice.at < 120000) return this.start(tab);
    await store.set({ actionAuthorized: { tabId: tab?.id ?? null, at: Date.now() } });
  }

  async attachCurrent(id, tabId) {
    const session = await this.repository.get(id);
    if (!session?.windowId) throw new Error('请先开始录制');
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || !tab.url) throw new Error('请点「手动加入」，再点当前网页的扩展图标');
    if (!allowedOrigin(session, originOf(tab.url))) throw new Error('该页面超出本段录制范围');
    const prior = await this.current(tabId);
    if (prior && prior.id !== id) throw new Error('该标签页正在使用另一份档案');
    const track = trackFor(session, tabId) || createTrack(session, tabId, session.pageId, 'manual-tab');
    if (track.windowId !== session.windowId) {
      track.from = session.pageId;
      track.pageId = null;
    }
    track.segmentId = currentSegment(session).id;
    track.windowId = session.windowId;
    track.origin = originOf(tab.url);
    await this.repository.save(session);
    await store.set({ [key(tabId)]: id });
    await store.remove(childKey(tabId));
    await this.install(session, tabId, true);
    await this.notify(id, true);
  }

  async setScope(session, scope) {
    if (!['single','manual','host','family','branch'].includes(scope)) throw new Error('请重新选择录制范围');
    if (['branch','family'].includes(scope) && !siteScope(session.origin)[scope]) throw new Error('当前地址仅支持同源模式');
    if (!['single','manual'].includes(scope) && !await chrome.permissions.contains(accessRequest(session.origin, scope))) {
      throw new Error('尚未授权自动关联，可选择手动关联后开始录制');
    }
    session.scope = scope;
    session.follow = !['single','manual'].includes(scope);
  }

  async follow(id, scope) {
    const session = await this.repository.get(id);
    if (!session?.windowId) throw new Error('请先开始录制');
    if (scope === 'manual') session.follow = false;
    else await this.setScope(session, scope);
    await this.repository.save(session);
    await this.notify(id);
  }

  async gap(session, reason, from, tabId) {
    session.gaps ??= [];
    if (session.gaps.some(g => !g.resolvedAt && g.tabId === tabId && g.windowId === session.windowId)) return;
    if (session.gaps.length < 100) session.gaps.push({
      at: Date.now(), tabId, windowId:session.windowId, reason, from: from || session.pageId, segmentId: currentSegment(session)?.id
    });
    await this.repository.save(session);
    await this.notify(session.id);
  }

  async parentFor(tab, automatic) {
    const choice = automatic ? null : await value('joinNext');
    const manual = choice && Date.now() - choice.at < 120000;
    const link = manual ? choice : await value(childKey(tab.id));
    if (!link || Date.now() - link.at > 600000) return null;
    const session = await this.repository.get(link.sessionId);
    if (!session?.running || !session.windowId || link.windowId !== session.windowId || (automatic && !session.follow)) return null;
    if (session.scope==='single' || !allowedOrigin(session, originOf(tab.url)) || (!manual && !session.follow)) return null;
    if (manual) await store.remove('joinNext');
    return { session, from: link.from, kind: manual ? 'manual-tab' : 'new-tab' };
  }

  async newWebpage({tabId,name,address}) {
    if (address) return openWebpage(address,name);
    const tab=await chrome.tabs.get(tabId);
    if (!tab.active || !originOf(tab.url)) throw new Error('请在目标网页点击工具栏 PageWeave 图标授权，或选择在新标签打开网址。');
    const old=await this.current(tabId);
    if (old && currentSegment(old)) throw new Error('当前标签正在录制或已暂停。请先结束本段，或选择在新标签打开网址。');
    const [ready]=await chrome.scripting.executeScript({target:{tabId},func:()=>!!document.body}).catch(()=>[]);
    if (!ready?.result) throw new Error('无法读取当前页，请在目标网页点击工具栏图标后重试。');
    if (old) await this.detach(old,tabId,'已为该标签新建独立网页');
    await forgetWebpage(tabId);
    return this.start(await chrome.tabs.get(tabId),{separate:true,name});
  }

  async leftWebpage(tabId,id,windowId) {
    const session=await this.current(tabId);
    if (session?.scope==='single' && session.id===id && session.windowId===windowId) {
      await this.detach(session,tabId,'已离开独立网页，记录已保存。新网页请另行建档。');
    }
  }

  async start(tab, { automatic = false, separate = false, name = '', background = false } = {}) {
    const origin = originOf(tab.url);
    let session = await this.current(tab.id);
    if (session && !await sameWebpage(session,tab.id)) {
      await this.detach(session,tab.id,'已切换网页，原档案已保存');
      session=null;
      separate=true;
    }
    if (session && !allowedOrigin(session, origin)) {
      await this.detach(session, tab.id, '已离开原网站');
      session = null;
    }
    if (!origin) {
      if (!automatic) await this.notify(null, true, '请在普通 HTTP 或 HTTPS 网页上点击扩展图标。');
      return;
    }
    if (!session) {
      const parent = separate ? null : await this.parentFor(tab, automatic);
      if (automatic && !parent) return;
      const now = Date.now();
      session = parent?.session || {
        id: crypto.randomUUID(), name:scrub(pageName(name)), scope:'single', follow:false,
        origin, tabId: tab.id, createdAt: now,
        updatedAt: now, running: true, segments: [], windowId: null, documents: [], tracks: {}, eventCount: 0, reason: ''
      };
      const track = createTrack(session, tab.id, parent?.from, parent?.kind);
      track.origin = origin;
      if (parent) {
        track.windowId = session.windowId;
        track.segmentId = currentSegment(session)?.id;
      }
      await this.repository.save(session);
      await store.set({ [key(tab.id)]: session.id });
      await store.remove(childKey(tab.id));
    }
    const track = trackFor(session, tab.id);
    if (!automatic && track.pageId && session.pageId !== track.pageId) {
      session.pageId = track.pageId;
      await this.repository.save(session);
    }
    if (!background && (!automatic || tab.active)) await this.notify(session.id, true);
    await this.install(session, tab.id, true);
    return { id: session.id, running: session.running, reason: session.reason };
  }

  async restart(id, tabId) {
    const session = await this.repository.get(id);
    if (!session) throw new Error('所选档案已移除');
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active || !allowedOrigin(session, originOf(tab.url))) {
      throw new Error('请在 ' + session.origin + ' 的目标页面点击工具栏图标');
    }
    const active = await this.current(tabId);
    if (active && active.id !== id) throw new Error('请先选中当前标签页正在录制的档案');
    const [probe] = await chrome.scripting.executeScript({ target: { tabId }, func: () => location.origin });
    if (probe?.result !== originOf(tab.url)) throw new Error('当前页面已切换，请重试');
    if (active) await this.stop(id);
    const next = await chrome.tabs.get(tabId);
    if (!next.active || originOf(next.url) !== originOf(tab.url)) throw new Error('页面已切换，原档案已保留');
    return this.start(next, { separate: true });
  }

  async install(session, tabId, refresh) {
    try {
      const target = { tabId };
      const track = trackFor(session, tabId);
      const tab = await chrome.tabs.get(tabId);
      const origin = originOf(tab.url);
      if (!allowedOrigin(session, origin)) throw new Error('不在授权范围内');
      if (track.origin !== origin) {
        track.origin = origin;
        await this.repository.save(session);
      }
      if (!session.windowId || track.windowId !== session.windowId) {
        // One-shot capture: no input listeners, navigation hooks or polling timer.
        const [loaded] = await chrome.scripting.executeScript({ target, files: scripts.slice(0,-3) });
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId, documentIds: [loaded.documentId] }, args: [origin, session.id, session.scope==='single',session.networkSince || 0],
          func: (origin, id, single, since) => {
            if (location.origin !== origin || !document.body) return null;
            const app = globalThis.PageWeave;
            app.recorder?.disconnect();
            // A new archive on the same document must not inherit earlier requests.
            const networkSince = single ? since || (app.binding && app.binding.id!==id ?
              Date.now() : Math.floor(performance.timeOrigin)) : 0;
            const resources = app.observeResources(networkSince);
            try {
              app.binding={id,path:app.dom.webpagePath()};
              const previous = app.lastPage;
              const pageId = previous?.idleSession === id && previous.href === location.href ?
                previous.pageId : crypto.randomUUID();
              app.lastPage = { pageId, href: location.href, idleSession: id };
              return { pageId, snapshot: app.snapshot(resources), startedAt: Date.now(), networkSince, events: [], standalone: true };
            } finally { resources.disconnect(); }
          }
        });
        if (!result) throw new Error('页面尚未就绪');
        await this.commit(session, track, result, true);
        await this.badge(tabId, false);
        return;
      }
      const [injected] = await chrome.scripting.executeScript({ target, files: scripts, injectImmediately: true });
      const [result] = await chrome.scripting.executeScript({
        target: { tabId, documentIds: [injected.documentId] },
        injectImmediately: true,
        args: [session.id, origin, refresh, session.windowId, currentSegment(session).windows.at(-1).startedAt, session.scope === 'single'],
        func: (id, origin, refresh, windowId, since, single) => {
          if (location.origin !== origin || !globalThis.PageWeave?.start) return false;
          globalThis.PageWeave.binding = { id, path: globalThis.PageWeave.dom.webpagePath() };
          globalThis.PageWeave.start(id, refresh, windowId, since, single);
          return true;
        }
      });
      if (!result?.result) throw new Error('无法访问当前页面');
      await this.configureSampler(session, track, injected.documentId);
      await this.repository.save(session);
      await this.badge(tabId, true);
    } catch (error) {
      await this.detach(session, tabId, '无法访问页面，请重新点击图标。' + error.message);
    }
  }

  async checkWebpage(tabId) {
    const session=await this.current(tabId);
    if (session?.scope==='single' && !session.windowId && !await sameWebpage(session,tabId)) {
      await this.detach(session,tabId,'已切换独立网页，原档案已保存');
    }
  }

  async continueTab(tab) {
    if (await acceptWebpage(this,tab)) return;
    const session = await this.current(tab.id);
    if (session?.scope==='single' && !await sameWebpage(session,tab.id)) {
      return this.detach(session,tab.id,'已离开独立网页，原档案已保存。请为新网页另行建档。');
    }
    if (!session) {
      const link = await value(childKey(tab.id));
      if (!link || tab.url === 'about:blank') return;
      const parent = await this.repository.get(link.sessionId);
      if (!parent?.windowId || link.windowId !== parent.windowId || Date.now() - link.at > 600000) return;
      if (!parent.follow || !allowedOrigin(parent, originOf(tab.url))) {
        const elapsed = Date.now() - link.at;
        if (elapsed < 2600 || (tab.status === 'loading' && elapsed < 10000)) {
          this.recheck(tab.id, Math.max(500,2650 - elapsed));
          return;
        }
        if (!link.warned) {
          await store.set({ [childKey(tab.id)]: { ...link, warned:true } });
          await this.gap(parent, parent.follow ? '新标签页超出范围或未获权限' : '新标签页尚未手动加入', link.from, tab.id);
        }
        return;
      }
      await this.start(tab, { automatic:true });
      return;
    }
    if (!allowedOrigin(session, originOf(tab.url))) {
      const track = trackFor(session,tab.id);
      if (session.windowId && !track.pendingExit) {
        track.pendingExit = Date.now();
        await this.repository.save(session);
        this.recheck(tab.id, 2200);
        return;
      }
      if (track.pendingExit && Date.now() - track.pendingExit < 2000) {
        this.recheck(tab.id,2200);
        return;
      }
      if (session.windowId) await this.gap(session, '页面离开本次录制范围或权限失效', track.pageId, tab.id);
      return this.detach(session, tab.id, '已离开录制范围或页面权限已失效');
    }
    if (trackFor(session,tab.id).pendingExit) {
      delete trackFor(session,tab.id).pendingExit;
      await this.repository.save(session);
      await this.notify(session.id);
    }
    if (session.windowId && trackFor(session, tab.id).windowId === session.windowId) {
      await this.install(session, tab.id, false);
    }
  }

  async resume(sender, sessionId) {
    const session = await this.current(sender.tab.id);
    if (session?.id !== sessionId || !allowedOrigin(session, sender.origin) || !session.windowId ||
        trackFor(session, sender.tab.id).windowId !== session.windowId) return;
    const tab = await chrome.tabs.get(sender.tab.id);
    if (allowedOrigin(session, originOf(tab.url))) await this.install(session, tab.id, false);
  }

  async activate(tabId) {
    const session = await this.current(tabId);
    if (!session) return;
    const track = trackFor(session, tabId);
    if (!session.windowId || track.windowId !== session.windowId) return;
    if (track.pageId && session.documents.find(doc => doc.id === track.pageId)?.windowId === session.windowId) {
      session.pageId = track.pageId;
      await this.commit(session, track, { pageId: track.pageId, events: [
        { type: 'activate', at: Date.now(), trackId: track.id }
      ] });
    }
    await this.notify(session.id, true);
  }

  async traceBatch({id,tabId,records}) {
    if (!Array.isArray(records) || records.length>50 || await value(key(tabId))!==id) {
      throw new Error('关联的标签或档案已切换');
    }
    const session=await this.repository.get(id);
    if (!session?.running) throw new Error('档案已关闭');
    const pages=new Map();
    let sampled=0,saved=0,skipped=0;
    for (const {pageId,windowId,row} of records) {
      const doc=documentAt(session,tabId,row.at);
      if (!doc || doc.id!==pageId || doc.windowId!==windowId || !row.requestId) continue;
      if ((doc.traceCount||0)>=3000) {
        doc.traceSkipped=(doc.traceSkipped||0)+1;
        skipped++;
        continue;
      }
      let response=row.response || {state:'off'};
      if (response.state==='sample') {
        if (!permittedResponse(session,doc,row)) response={state:'scope'};
        else if ((doc.sampleCount||0)>=150) response={state:'quota'};
        else {
          doc.sampleCount=(doc.sampleCount||0)+1;
          sampled++;
        }
      }
      if (!pages.has(pageId)) pages.set(pageId,[]);
      pages.get(pageId).push(scrub({...networkRecord(row),response}));
      doc.traceCount=(doc.traceCount||0)+1;
      saved++;
    }
    if (saved || skipped) {
      session.updatedAt=Date.now();
      await this.repository.appendTraces(session,pages);
      await this.notify(id);
    }
    return {saved,sampled};
  }

  async assignNetwork({id,pageId,rows,tabId}) {
    if (!Array.isArray(rows) || rows.length > 3000) throw new Error('网络清单超过每页 3,000 条的上限');
    if (rows.length) {
      const session=await this.current(tabId);
      if (session?.id!==id || !await sameWebpage(session,tabId)) throw new Error('网页已切换，请重新选择档案。');
      if (session.scope==='single' && rows.some(r=>!(r.at>=session.networkSince))) {
        throw new Error('网络清单包含其他网页的请求，请重新选择。');
      }
    }
    await this.repository.assignNetwork(id,pageId,rows.map(networkRecord),tabId);
    await this.notify(id);
  }

  async toggleFrames(id, enabled) {
    const session = await this.repository.get(id);
    if (!session?.running) throw new Error('档案已关闭');
    session.autoFrames = !!enabled;
    const segment = currentSegment(session);
    if (segment) (segment.frameSettings ??= []).push({ at:Date.now(), enabled:session.autoFrames });
    await this.repository.save(session);
    await this.notify(id);
  }

  async configureSampler(session, track, documentId) {
    const enabled = session.autoSamples !== false;
    const target = {tabId:track.tabId};
    if (documentId) target.documentIds = [documentId];
    try {
      const [bridge] = await chrome.scripting.executeScript({
        target, injectImmediately:true, args:[session.id,session.windowId,track.origin,enabled],
        func:(id, windowId, origin, active) => {
          const recorder = globalThis.PageWeave?.recorder;
          if (location.origin !== origin || recorder?.id !== id || recorder.windowId !== windowId) return null;
          return recorder.setSampling(active);
        }
      });
      if (bridge?.result == null) throw new Error('录制页已切换');
      if (bridge.result) {
        const docTarget = {tabId:track.tabId, documentIds:[bridge.documentId]};
        const [hook] = await chrome.scripting.executeScript({
          target:docTarget, world:'MAIN', injectImmediately:true,
          args:[bridge.result, {
            all:true, methods:['GET','POST'], allowJsonp:true, maxPackets:400,
            maxBytes:sampleLimit, totalMaxBytes:12 * 1024 * 1024, recording:true
          }],
          func:installMainWorldTap
        }).catch(() => []);
        if (!hook?.result?.installed) {
          await chrome.scripting.executeScript({
            target:docTarget, args:[session.id,session.windowId],
            func:(id, win) => {
              const rec = globalThis.PageWeave?.recorder;
              if (rec?.id === id && rec.windowId === win) rec.setSampling(false);
            }
          }).catch(() => {});
          throw new Error('响应采样未接入');
        }
      }
      track.sampleState = enabled ? 'ready' : 'off';
    } catch {
      track.sampleState = 'failed';
    }
  }

  async toggleSamples(id, enabled) {
    const session = await this.repository.get(id);
    if (!session?.running) throw new Error('档案已关闭');
    session.autoSamples = !!enabled;
    const tracks = openTracks(session).filter(t => session.windowId && t.windowId === session.windowId);
    for (const track of tracks) await this.configureSampler(session, track);
    await this.repository.save(session);
    await this.notify(id);
    return {failed:tracks.filter(t => t.sampleState === 'failed').length};
  }

  async ingest(sender, packet) {
    const tabId = sender.tab.id;
    const session = await this.current(tabId);
    if (!session || !allowedOrigin(session, sender.origin) || session.id !== packet.sessionId ||
        sender.origin !== trackFor(session, tabId).origin) return false;
    if (!session.windowId || session.windowId !== packet.windowId ||
        trackFor(session, tabId).windowId !== session.windowId) return false;
    if (packet.error) {
      await this.detach(session, tabId, '快照采集已停止。' + scrub(packet.error));
      return false;
    }
    try {
      return await this.commit(session, trackFor(session, tabId), packet, sender.tab.active);
    } catch (error) {
      const saved = await this.repository.get(session.id);
      await this.detach(saved, tabId, '写入本地档案失败。' + error.message);
      throw error;
    }
  }

  async commit(session, track, packet, active = false) {
    const { pageId, snapshot, events, changes = [] } = scrub(packet);
    if (packet.standalone && session.scope==='single' && packet.networkSince) {
      session.networkSince=packet.networkSince;
    }
    const segment = packet.standalone ? null : currentSegment(session);
    const windowId = segment ? session.windowId : null;
    let doc = session.documents.find(d => d.id === pageId);
    if (doc && (doc.trackId !== track.id || doc.windowId !== windowId)) return false;
    if (!doc && !snapshot) return false;
    if (!doc) {
      if (session.documents.length >= 60) {
        await this.detach(session, track.tabId, '已达每份档案 60 页上限');
        return false;
      }
      const previous = session.documents.find(item => item.id === (track.pageId || track.from));
      const sameWindow = !!windowId && previous?.windowId === windowId;
      doc = {
        id: pageId, segmentId: segment?.id || null, windowId, trackId: track.id, startedAt: packet.startedAt,
        from: sameWindow ? previous.id : null,
        transition: !sameWindow ? 'start' : track.pageId ? packet.transition || 'navigation' : track.kind,
        counts: {}, eventCount: 0
      };
      const last=previous?.lastClick;
      if (sameWindow && last && doc.startedAt>=last.at && doc.startedAt-last.at<=4000) {
        doc.previousAction={id:last.actionId,from:previous.id,
          basis:last.destination && last.destination===snapshot.url?'destination':'time-candidate'};
      }
      session.documents.push(doc);
      track.pageId = pageId;
      if (active || !session.pageId) session.pageId = pageId;
    }
    let page = null;
    if (snapshot) {
      for (const gap of session.gaps || []) {
        if (windowId && gap.windowId === windowId && gap.tabId === track.tabId && !gap.resolvedAt) {
          gap.resolvedAt = Date.now();
          gap.recoveryPageId = pageId;
        }
      }
      Object.assign(doc, {
        title: snapshot.title, url: snapshot.url, capturedAt: snapshot.capturedAt,
        limits: snapshot.limits, controls: snapshot.controls?.length,
        nodeCount: snapshot.dom.count, resources: snapshot.assets.entries.length,
        openRoots: snapshot.openRoots?.length || 0, fragments: snapshot.fragments?.length || 0
      });
      page = { ...snapshot, id: pageId, sessionId: session.id, segmentId: doc.segmentId, windowId: doc.windowId };
    }
    const accepted = events.slice(0, Math.max(0, 20000 - session.eventCount));
    for (const event of accepted) {
      if (event.type === 'sampler') track.sampleState = event.state;
      if (event.type==='click') {
        doc.lastClick={actionId:event.actionId,at:event.at,destination:event.destination};
        if (segment) segment.clickCount=(segment.clickCount||0)+1;
      }
      event.segmentId = doc.segmentId;
      event.windowId = doc.windowId;
      if (segment && ['click','change','submit','scroll'].includes(event.type)) segment.actionCount++;
      doc.counts[event.type] = (doc.counts[event.type] || 0) + 1;
      if (event.before?.truncated || event.after?.truncated) doc.contextLimited = true;
    }
    const frames = packet.standalone ? [] : await keyframes(session,track,pageId,accepted);
    doc.autoCaptured = (doc.autoCaptured || 0) + frames.length;
    doc.frameMisses = (doc.frameMisses || 0) + accepted.filter(e => e.frame?.status === 'missed').length;
    doc.changeCount = (doc.changeCount || 0) + changes.length;
    doc.skippedChanges = (doc.skippedChanges || 0) + (packet.skippedChanges || 0);
    if (changes.length) doc.lastChangeSeq = changes.at(-1).seq;
    if (page) doc.revisionCount = (doc.revisionCount || 0) + 1;
    doc.eventCount += accepted.length;
    session.eventCount += accepted.length;
    if (accepted.length < events.length) session.logLimited = true;
    session.updatedAt = Date.now();
    await this.repository.commit(session, page, accepted, pageId, changes, frames, packet.collectedRows);
    if (Array.isArray(packet.apiSamples) && packet.apiSamples.length && doc && session.autoSamples !== false) {
      const groups = new Map();
      for (const raw of packet.apiSamples) {
        const owner = documentAt(session, track.tabId, raw.at);
        if (!owner || owner.windowId !== windowId || owner.trackId !== track.id) {
          doc.traceSkipped = (doc.traceSkipped || 0) + 1;
          continue;
        }
        if ((owner.traceCount || 0) >= 3000) {
          owner.traceSkipped = (owner.traceSkipped || 0) + 1;
          continue;
        }
        const row = networkRecord({
          requestId: raw.requestId,
          path: raw.path,
          method: raw.method || 'GET',
          status: raw.status || 200,
          category: 'fetch',
          mime: 'application/json',
          initiator: 'fetch',
          at: raw.at,
          ms: raw.ms || 0,
          bytes: raw.decodedBytes || 0,
          decodedBytes: raw.decodedBytes || 0,
          queryKeys: raw.queryKeys || []
        });
        const policy = raw.omitted || samplePolicy(row);
        let response;
        if (policy) response = { state: policy };
        else if (!permittedResponse(session, owner, row)) response = { state: 'scope' };
        else if ((owner.sampleCount || 0) >= 150) response = { state: 'quota' };
        else {
          response = sampleBody(raw.rawJson, 'application/json');
          if (response.state === 'sample') owner.sampleCount = (owner.sampleCount || 0) + 1;
        }
        if (!groups.has(owner.id)) groups.set(owner.id, []);
        groups.get(owner.id).push(scrub({ ...row, source:'recorder', response }));
        owner.traceCount = (owner.traceCount || 0) + 1;
      }
      session.updatedAt = Date.now();
      await this.repository.appendTraces(session, groups);
    }
    await this.notify(session.id);
    return true;
  }

  async refresh(id) {
    const session = await this.repository.get(id);
    if (!session?.running) throw new Error('档案已结束，请重新点击扩展图标');
    const track = openTracks(session).find(t => t.pageId === session.pageId) || openTracks(session)[0];
    if (track && !await sameWebpage(session,track.tabId)) throw new Error('当前网页已变化，请点击「新建网页」。');
    if (track) await this.install(session, track.tabId, true);
  }

  async screenshot(id, tabId, pageId) {
    const session = await this.current(tabId);
    const track = session && trackFor(session, tabId);
    if (session?.id !== id || !track?.pageId || track.pageId !== pageId) {
      throw new Error('请切到当前正在录制的页面，取消历史页选择后再截图');
    }
    async function assertTarget() {
      const tab = await chrome.tabs.get(tabId);
      if (!tab.active || originOf(tab.url) !== track.origin) throw new Error('页面已切换，未保存截图');
      if (!session.windowId || track.windowId !== session.windowId) {
        const [probe] = await chrome.scripting.executeScript({ target: { tabId }, func: () => {
          const last = globalThis.PageWeave?.lastPage;
          return last?.href === location.href ? last.pageId : null;
        } });
        if (probe.result !== pageId) throw new Error('请先更新当前页面快照');
        return tab.windowId;
      }
      const response = await chrome.tabs.sendMessage(tabId, { type: 'pageIdentity', id }, { frameId: 0 });
      if (response?.pageId !== pageId) throw new Error('页面正在切换，请稍后重试');
      return tab.windowId;
    }
    const windowId = await assertTarget();
    const capturedAt = Date.now();
    if (!acquireSlot()) throw new Error('截图间隔过短，请稍后再试');
    const data = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 82 }).catch(() => {
      throw new Error('截图未成功，请在当前标签页点击一次 PageWeave 图标后再试');
    });
    if (await assertTarget() !== windowId) throw new Error('窗口已切换，未保存截图');
    const blob = await (await fetch(data)).blob();
    await this.repository.attachImage(session, pageId, { capturedAt, blob });
    await this.notify(id);
  }

  async unbind(session, track, reason) {
    track.closedAt = Date.now();
    track.reason = reason;
    if (await value(key(track.tabId)) === session.id) {
      await store.remove(key(track.tabId));
      await this.badge(track.tabId, false);
    }
  }

  async detach(session, tabId, reason) {
    const track = trackFor(session, tabId);
    if (!track) return;
    await this.unbind(session, track, reason);
    const remaining = openTracks(session);
    if (session.windowId && !remaining.some(t => t.windowId === session.windowId)) {
      const at = reason === '浏览器或扩展已重启' ? session.updatedAt : Date.now();
      closeWindow(session, true, at);
    }
    if (!remaining.length) {
      closeWindow(session, true);
      session.running = false;
      session.reason = reason;
    } else if (session.pageId === track.pageId) {
      session.pageId = remaining.find(t => t.pageId)?.pageId || session.pageId;
    }
    session.updatedAt = Date.now();
    await this.repository.save(session);
    await this.notify(session.id);
  }

  async record({ id, type, tabId, name, scope, autoFrames, autoSamples }) {
    const session = await this.repository.get(id);
    if (!session?.running) throw new Error('请在目标网页点击扩展图标，打开当前档案');
    if (type === 'begin' || type === 'continue') {
      const tab = await chrome.tabs.get(tabId);
      const track = trackFor(session, tabId);
      if (track && !await sameWebpage(session,tabId)) throw new Error('已切换网页，请先「新建网页」。');
      if (type === 'begin') await this.setScope(session, scope || 'single');
      if (!track || !tab.active || !allowedOrigin(session, originOf(tab.url))) {
        throw new Error('请切换到本档案对应的网页，再开始录制');
      }
      if (session.documents.length >= 60 || session.logLimited) throw new Error('档案已满，请重新采集');
      const resume = type === 'continue';
      const segment = startWindow(session, name, resume);
      segment.scope = session.scope;
      session.autoFrames = !!autoFrames;
      session.autoSamples = autoSamples !== false;
      (segment.frameSettings ??= []).push({ at:Date.now(), enabled:session.autoFrames });
      // Start each new segment only in the explicitly selected tab.
      // A resume can also revive the tabs belonging to this same segment.
      const tracks = openTracks(session).filter(t => t === track || (resume && t.segmentId === segment.id));
      for (const item of tracks) {
        item.windowId = session.windowId;
        item.segmentId = segment.id;
      }
      session.pageId = track.pageId;
      await this.repository.save(session);
      for (const item of tracks) {
        if (!session.windowId) break;
        await this.install(session, item.tabId, true);
      }
      await this.notify(id);
      if (!session.windowId) throw new Error('无法开始录制，请刷新目标网页再试');
    } else {
      if (!currentSegment(session)) throw new Error('没有进行中的录制');
      if (type === 'pause' && !session.windowId) return;
      await this.freeze(session, type === 'end');
    }
  }

  async freeze(session, end) {
    const windowId = session.windowId;
    const stoppedAt = Date.now();
    if (windowId) {
      const tracks = openTracks(session).filter(t => t.windowId === windowId);
      const replies = await Promise.allSettled(tracks.map(track =>
        chrome.tabs.sendMessage(track.tabId, { type: 'stopCapture', id: session.id, windowId }, { frameId: 0 })
      ));
      for (const [index, track] of tracks.entries()) {
        const packet = replies[index].value;
        if (packet?.sessionId === session.id) {
          if (packet.oldEvents) await this.commit(session, track, packet.oldEvents);
          await this.commit(session, track, packet);
        } else {
          session.missedFinal = (session.missedFinal || 0) + 1;
        }
        track.windowId = null;
        await this.badge(track.tabId, false);
      }
    }
    closeWindow(session, end, stoppedAt);
    if (end) session.autoFrames = false;
    await this.repository.save(session);
    await this.notify(session.id);
  }

  async stop(id) {
    const session = await this.repository.get(id);
    if (!session?.running) return;
    if (currentSegment(session)) await this.freeze(session, true);
    for (const track of openTracks(session)) await this.unbind(session, track, '手动停止');
    session.running = false;
    session.reason = session.missedFinal ? '部分页面未返回最终快照，已保留先前数据' : '档案已保存在本机';
    session.updatedAt = Date.now();
    await this.repository.save(session);
    await this.notify(id);
  }

  async closeTab(tabId) {
    await forgetWebpage(tabId);
    await store.remove(childKey(tabId));
    const session = await this.current(tabId);
    if (session) await this.detach(session, tabId, '标签页已关闭');
  }

  async reconcile() {
    for (const session of await this.repository.sessions()) {
      if (!session.running) continue;
      if (!session.tracks) {
        session.running = false;
        session.reason = '旧版档案已结束';
        await this.repository.save(session);
      }
      for (const track of openTracks(session)) {
        if (await value(key(track.tabId)) !== session.id) {
          await this.detach(session, track.tabId, '浏览器或扩展已重启');
        }
      }
    }
  }

  async remove(id) {
    await this.stop(id);
    await this.repository.remove(id);
    if (await value('selected') === id) await store.remove('selected');
    await this.notify(id);
  }
}
