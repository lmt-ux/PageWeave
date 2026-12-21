import { siteScope } from '../services/scope.js';
import { normalizeTapSpec, installMainWorldTap } from './networkTap.js';

const RUNTIME_SCRIPTS = [
  'collectors/privacy.js',
  'collectors/dom.js',
  'collectors/quality.js',
  'collectors/lists.js',
  'collectors/components.js',
  'collectors/snapshot.js',
  'projects/pageRuntime.js'
];

let activeRun = null;

function cleanPageURL(href) {
  try {
    const u = new URL(href);
    return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : '';
  } catch {
    return '';
  }
}

async function findTargetTab() {
  const panelURL = chrome.runtime.getURL('panel/index.html');
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && active.url !== panelURL) return active;
  const all = await chrome.tabs.query({ currentWindow: true });
  return all.reverse().find(t => t.url !== panelURL && (!t.url || /^https?:/i.test(t.url))) || active || null;
}

export async function inspectActiveTab() {
  const tab = await findTargetTab();
  if (!tab?.id) return { tabId: null, status: 'none', title: '未找到活动标签页', url: '', host: '' };
  if (!tab.url) {
    return { tabId: tab.id, status: 'unauthorized', title: tab.title || '当前网页（点击运行或扩展图标授权）', url: '', host: '' };
  }
  const clean = cleanPageURL(tab.url);
  if (!clean) {
    return { tabId: tab.id, status: 'restricted', title: '浏览器内部页面', url: '', host: '' };
  }
  const parsed = new URL(tab.url);
  return {
    tabId: tab.id,
    status: 'ready',
    title: tab.title || parsed.host,
    url: clean,
    fullUrl: tab.url,
    host: parsed.host
  };
}

async function probeTab(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({ href: location.href, title: document.title, ready: !!document.body })
  }).catch(() => []);
  return res?.result ? { ...res.result, documentId: res.documentId } : null;
}

async function ensureAccess(tabId, project, requireHostGrant = false) {
  let probed = await probeTab(tabId);
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new Error('未找到目标网页标签，请切换到目标网页后重试。');
  if (tab.url && !cleanPageURL(tab.url)) {
    throw new Error('当前标签不是普通 HTTP / HTTPS 网页，请切换到目标网站后再运行。');
  }

  let origins = null;
  const knownHref = probed?.href || tab.url;
  if (knownHref && cleanPageURL(knownHref)) {
    origins = [siteScope(new URL(knownHref).origin).exact];
  } else if (Array.isArray(project.origins) && project.origins.length) {
    origins = project.origins;
  }

  if (requireHostGrant && origins) {
    const hasGrant = await chrome.permissions.contains({ origins }).catch(() => false);
    if (!hasGrant) {
      const granted = await chrome.permissions.request({ origins }).catch(() => false);
      if (!granted) throw new Error('「重刷捕获首屏接口」需要授予当前网站访问权限。');
    }
  }

  if (probed) return probed;

  if (origins) {
    const granted = await chrome.permissions.request({ origins }).catch(() => false);
    if (!granted) throw new Error('未授予当前网站访问权限。也可点击浏览器右上角 PageWeave 图标授权后重试。');
    probed = await probeTab(tabId);
  }
  if (!probed) {
    throw new Error('当前网页尚未向扩展授权，请先点击浏览器右上角 PageWeave 图标，再点「运行」。');
  }
  return probed;
}

async function reloadTabWithEarlyTap(tabId, originHref, isCancelled) {
  const originPattern = siteScope(new URL(originHref).origin).exact;
  const scriptId = 'pw-early-' + crypto.randomUUID();
  let registered = false;
  if (chrome.scripting.registerContentScripts) {
    await chrome.scripting.registerContentScripts([{
      id: scriptId,
      matches: [originPattern],
      js: ['projects/earlyTapMain.js'],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: false
    }]);
    registered = true;
  }
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => finish(new Error('页面重新加载超时，请检查网络连接后重试。')), 22000);
      const pollCancel = setInterval(() => {
        if (isCancelled()) finish(new Error('已取消页面重刷。'));
      }, 120);
      function onUpdated(updatedId, change) {
        if (updatedId === tabId && change.status === 'complete') finish(null);
      }
      function finish(err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(pollCancel);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        if (err) reject(err);
        else resolve();
      }
      chrome.tabs.onUpdated.addListener(onUpdated);
      const reloadCall = chrome.tabs.reload ? chrome.tabs.reload(tabId) :
        chrome.scripting.executeScript({ target: { tabId }, func: () => location.reload() });
      Promise.resolve(reloadCall).catch(err => finish(err));
    });
  } finally {
    if (registered && chrome.scripting.unregisterContentScripts) {
      await chrome.scripting.unregisterContentScripts({ ids: [scriptId] }).catch(() => {});
    }
  }
}

// Shared keyword navigation. Both the plain run entry and the task center drive
// the site's own search page through this function, so filling keywords always
// means an in-site search instead of a local filter on whatever is open.
export async function searchProjectTab({scope,tabId=null,word,previous='',source='',verify=()=>{},onPhase=null}) {
  const url=scope.urlFor(word,source);
  if (url.origin !== scope.origin || url.protocol !== 'https:') throw new Error('站内搜索地址超出项目范围。');
  verify();
  if (tabId==null) {
    const tab=await chrome.tabs.create({url:url.href,active:true});
    tabId=tab.id;
  } else {
    const old=await chrome.tabs.get(tabId).catch(()=>null);
    if (!old?.active || !scope.isResult(old.url,old.title,previous)) {
      throw new Error('搜索页已切换，已停止后续搜索并保留当前页面。');
    }
    verify();
    await chrome.tabs.update(tabId,{url:url.href});
  }
  onPhase?.('正在搜索「'+word+'」…');
  const deadline=Date.now()+25000;
  while (Date.now()<deadline) {
    await new Promise(resolve=>setTimeout(resolve,250));
    verify();
    const t=await chrome.tabs.get(tabId).catch(()=>null);
    if (!t?.active) throw new Error('请保持搜索标签页在前台。');
    if (t.status!=='complete') continue;
    if (!t.url) throw new Error('无法访问搜索页，请检查登录或授权。');
    const loaded=new URL(t.url);
    if (loaded.origin!==scope.origin || /login|verify|captcha|security-check/.test(loaded.pathname)) {
      throw new Error('网站要求确认访问，请在浏览器处理后再继续。');
    }
    if (scope.isResult(t.url,t.title,word)) return {tabId,previous:word};
    if (!scope.isListing(loaded)) throw new Error('没有进入站内搜索结果，未读取首页推荐。请检查页面或登录状态。');
  }
  throw new Error('等待搜索结果超时或关键词不匹配，未读取其他页面。');
}

// Native form submissions can destroy the isolated world. Bind the collector
// to the new document only after the original tab reaches a permitted route.
async function followEntry(entry, tabId, source, options, onProgress, cancelled) {
  const verify = async () => {
    if (cancelled?.() || activeRun.stopping) throw new Error('已取消搜索。');
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.active) throw new Error('搜索标签已切换，已停止。');
  };
  await verify();
  onProgress?.('正在填写首页搜索框…');
  const readyBy = Date.now() + 5000;
  let submission;
  for (;;) {
    [submission] = await chrome.scripting.executeScript({
      target:{tabId, documentIds:[source.documentId]}, func:entry.submit, args:[options.query]
    });
    if (!submission?.result?.retry || Date.now() >= readyBy) break;
    await new Promise(resolve => setTimeout(resolve, 250));
    await verify();
  }
  if (!submission?.result?.submitted) throw new Error(submission?.result?.error || '未能确认首页搜索提交。');
  onProgress?.('已提交搜索，正在等待结果页…');
  const deadline = Date.now() + 18000;
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 200));
    await verify();
    const probe = await probeTab(tabId);
    if (!probe?.ready) continue;
    if (new URL(probe.href).origin !== new URL(source.href).origin) throw new Error('搜索离开原网站，已停止。');
    if (entry.result(probe.href)) return probe;
    if (!entry.matches(probe.href)) throw new Error('未进入搜索结果，请检查登录状态或安全验证。');
  }
  throw new Error('等待搜索页超时，请核对网站是否已完成搜索。');
}

export function isProjectRunning() {
  return !!activeRun;
}

export function isProjectPaused() {
  return !!activeRun?.paused;
}

export async function togglePauseActiveProject() {
  const current = activeRun;
  if (!current || current.stopping || !current.docTarget) return false;
  const nextPaused = !current.paused;
  current.paused = nextPaused;
  await chrome.scripting.executeScript({
    target: current.docTarget,
    args: [current.runId, nextPaused],
    func: (id, pauseIt) => pauseIt ?
      globalThis.PageWeave?.automation?.pause(id) :
      globalThis.PageWeave?.automation?.resume(id)
  }).catch(() => {});
  return nextPaused;
}

export async function stopActiveProject() {
  const current = activeRun;
  if (!current || current.stopping) return false;
  current.stopping = true;
  current.paused = false;
  current.onProgress?.('正在结束运行并整理已采集的数据…');
  if (current.docTarget) {
    await chrome.scripting.executeScript({
      target: current.docTarget,
      args: [current.runId],
      func: id => globalThis.PageWeave?.automation?.stop(id)
    }).catch(() => {});
  }
  return true;
}

export async function executeProject(project, options = {}, { onProgress, onLiveTap, task, onCheckpoint, expectedTab, cancelled } = {}) {
  if (activeRun) throw new Error('已有项目正在运行，请先等待完成或点击结束。');
  const targetInfo = await inspectActiveTab();
  if (expectedTab!=null && expectedTab!==targetInfo.tabId) throw new Error('目标标签已切换，任务暂停。');


  const execOptions = project.prepareOptions ? project.prepareOptions(options) : options;
  const tapSpec = normalizeTapSpec(project.networkTap, execOptions);
  const reloadFirst = !!(tapSpec && execOptions?.reloadFirst);

  // Keywords entered in the plain run entry trigger a real in-site search,
  // using the same navigation the task center uses.
  const keywords = !task && Array.isArray(execOptions?.searchWords) ? execOptions.searchWords.filter(Boolean) : [];
  if (keywords.length > 20) throw new Error('搜索词最多 20 个，请减少后重试。');
  if (keywords.some(w => w.length > 80)) throw new Error('每个搜索词不超过 80 字，请缩短后重试。');
  let navTab = targetInfo.tabId, navPrevious = '', navSource = '';
  if (keywords.length) {
    const scope = project.searchScope;
    if (!scope?.origin) throw new Error('此插件不支持关键词搜索。');
    onProgress?.('正在检查搜索权限…');
    const origins = [siteScope(scope.origin).exact];
    if (!await chrome.permissions.contains({origins}).catch(()=>false) &&
        !await chrome.permissions.request({origins}).catch(()=>false)) {
      throw new Error('关键词搜索需要「'+scope.site+'」网站访问权限，未授权。');
    }
    navSource = targetInfo.fullUrl || '';
    navTab = null;
  } else if (!targetInfo.tabId || targetInfo.status==='restricted') {
    throw new Error('请先打开需要运行插件的普通网页。');
  }

  let probed, url;
  if (!keywords.length) {
    onProgress?.('正在检查网页权限与运行环境…');
    probed = await ensureAccess(navTab, project, reloadFirst);
    url = cleanPageURL(probed.href);
    if (!url || !probed.ready) throw new Error('当前网页尚未加载完成，请稍后重试。');
    if (project.matches && !project.matches(probed.href)) throw new Error('此插件适用于「'+project.site+'」，当前网页不匹配。');
  }

  const runId = crypto.randomUUID();
  const tapChannel = tapSpec ? '__pw_tap_' + crypto.randomUUID() : '';
  const listener = (message,sender,respond) => {
    if (message?.runId !== runId) return;
    if (message.type==='projectCheckpoint') {
      if (!onCheckpoint || sender.tab?.id!==activeRun?.tabId || sender.frameId!==0 ||
          sender.documentId!==activeRun?.docTarget?.documentIds[0]) return false;
      onCheckpoint(message.part).then(()=>respond({ok:true}),err=>respond({ok:false,error:err.message}));
      return true;
    }
    if (message.type === 'projectProgress') {
      activeRun.lastPhase = message.text;
      if (!activeRun.paused) onProgress?.(message.text);
    } else if (message.type === 'projectLiveTap') {
      onLiveTap?.({ count: message.count, samples: message.samples || [] });
    }
  };
  activeRun = { runId, tabId: navTab, docTarget: null, tapChannel, paused: false, stopping: false, lastPhase: '', onProgress };
  chrome.runtime.onMessage.addListener(listener);

  try {
    if (keywords.length) {
      const nav = await searchProjectTab({
        scope: project.searchScope, tabId: navTab, word: keywords[0],
        previous: navPrevious, source: navSource,
        verify: () => { if (cancelled?.() || activeRun.stopping) throw new Error('任务已取消。'); },
        onPhase: text => { activeRun.lastPhase = text; onProgress?.(text); }
      });
      navTab = nav.tabId;
      activeRun.tabId = navTab;
      navPrevious = nav.previous;
      navSource = (await chrome.tabs.get(navTab)).url;
      probed = await ensureAccess(navTab, project, reloadFirst);
      url = cleanPageURL(probed.href);
      if (!url || !probed.ready) throw new Error('搜索页尚未加载完成，请稍后重试。');
      if (project.matches && !project.matches(probed.href)) {
        throw new Error('搜索页地址与插件适用范围不符，请确认站点未跳转。');
      }
    }
    if (project.entry?.matches(probed.href)) {
      probed = await followEntry(project.entry, navTab, probed, execOptions, onProgress, cancelled);
      url = cleanPageURL(probed.href);
      execOptions.fromEntry = true;
    }
    if (reloadFirst) {
      onProgress?.('正在挂载首屏接口钩子并重刷页面（从第 1 页首包开始捕获）…');
      await reloadTabWithEarlyTap(navTab, probed.href, () => activeRun?.stopping);
      probed = await probeTab(navTab);
      url = cleanPageURL(probed?.href);
      if (!url) throw new Error('页面重刷后无法访问，请确认未跳转到其他站点。');
    }

    const [loaded] = await chrome.scripting.executeScript({
      target: { tabId: navTab, documentIds:[probed.documentId] },
      files: RUNTIME_SCRIPTS
    });
    if (!loaded?.documentId) throw new Error('无法在当前网页初始化插件运行环境。');

    const docTarget = { tabId: navTab, documentIds: [loaded.documentId] };
    activeRun.docTarget = docTarget;
    let claimedEarly = false;

    await chrome.scripting.executeScript({
      target: docTarget,
      args: [runId, execOptions, { tapChannel, task:task||null }],
      func: (id, opts, meta) => globalThis.PageWeave.automation.begin(id, opts, meta)
    });

    if (tapSpec) {
      if (reloadFirst) {
        await chrome.scripting.executeScript({
          target: docTarget,
          world: 'MAIN',
          args: [tapChannel, tapSpec],
          func: (ch, sp) => {
            try {
              const h = new BroadcastChannel('__pw_early_handoff__');
              h.postMessage({ kind: 'activate', channelName: ch, spec: sp });
              h.close();
            } catch { /* ignore */ }
          }
        }).catch(() => {});
        const [claimCheck] = await chrome.scripting.executeScript({
          target: docTarget,
          func: async () => {
            for (let i = 0; i < 6; i++) {
              if (globalThis.PageWeave?.automation?.earlyClaimed()) return true;
              await new Promise(r => setTimeout(r, 20));
            }
            return !!globalThis.PageWeave?.automation?.earlyClaimed();
          }
        }).catch(() => []);
        claimedEarly = !!claimCheck?.result;
      }
      if (!claimedEarly) {
        await chrome.scripting.executeScript({
          target: docTarget,
          world: 'MAIN',
          args: [tapChannel, tapSpec],
          func: installMainWorldTap
        });
      }
      if (reloadFirst) {
        // Give initial SPA XHR/fetch calls after window.onload a brief settle window.
        await chrome.scripting.executeScript({
          target: docTarget,
          func: () => globalThis.PageWeave?.automation?.sleep(450)
        }).catch(() => {});
      }
    }

    const noticesExtra = [];
    let aggregate = null, lastPacket = null, lastEnd = null;
    const total = keywords.length || 1;
    try {
      for (let index = 0; index < total; index++) {
        if (index > 0) {
          const gap = Math.max(0, Number(execOptions?.interval) || 3000);
          const endAt = Date.now() + gap;
          while (Date.now() < endAt) {
            if (cancelled?.() || activeRun.stopping) throw new Error('任务已取消。');
            onProgress?.('等待下一关键词 · ' + Math.ceil((endAt - Date.now()) / 1000) + ' 秒');
            await new Promise(resolve => setTimeout(resolve, 300));
          }
          const nav = await searchProjectTab({
            scope: project.searchScope, tabId: navTab, word: keywords[index],
            previous: navPrevious, source: navSource,
            verify: () => { if (cancelled?.() || activeRun.stopping) throw new Error('任务已取消。'); },
            onPhase: text => { activeRun.lastPhase = text; onProgress?.(text); }
          });
          navTab = nav.tabId;
          activeRun.tabId = navTab;
          navPrevious = nav.previous;
          navSource = (await chrome.tabs.get(navTab)).url;
          probed = await ensureAccess(navTab, project, reloadFirst);
          url = cleanPageURL(probed.href);
          if (!url || !probed.ready) throw new Error('搜索页尚未加载完成，请稍后重试。');
          if (project.matches && !project.matches(probed.href)) {
            throw new Error('搜索页地址与插件适用范围不符，请确认站点未跳转。');
          }
          const [reloaded] = await chrome.scripting.executeScript({
            target: { tabId: navTab, documentIds: [probed.documentId] },
            files: RUNTIME_SCRIPTS
          });
          if (!reloaded?.documentId) throw new Error('无法在搜索页初始化插件运行环境。');
          docTarget.tabId = navTab;
          docTarget.documentIds = [reloaded.documentId];
          await chrome.scripting.executeScript({
            target: docTarget,
            args: [runId, execOptions, { tapChannel, task: task || null }],
            func: (id, opts, meta) => globalThis.PageWeave.automation.begin(id, opts, meta)
          });
          if (tapSpec && !claimedEarly) {
            await chrome.scripting.executeScript({
              target: docTarget,
              world: 'MAIN',
              args: [tapChannel, tapSpec],
              func: installMainWorldTap
            });
          }
        }

        const initialText = '正在执行「' + project.name + '」' +
          (keywords.length ? '（关键词 ' + (index + 1) + '/' + total + ' · ' + keywords[index] + '）' : '') +
          (tapSpec ? '（接口旁路监听已就绪）…' : '…');
        activeRun.lastPhase = initialText;
        onProgress?.(initialText);

        if (cancelled?.() || activeRun.stopping) throw new Error('任务已取消。');
        if (task) {
          const [test]=await chrome.scripting.executeScript({target:docTarget,func:()=>globalThis.PageWeave.automation.blocked()});
          if (test?.result) throw new Error('页面要求登录、验证或限制访问，任务已暂停。');
        }
        const [packet] = await chrome.scripting.executeScript({
          target: docTarget,
          args: [keywords.length ? {...execOptions,expectedKeyword:keywords[index]} : execOptions],
          func: project.collect
        });
        if (!packet?.result) throw new Error('项目未返回数据，可能已跳转或刷新，已保留之前的进度。');
        const [finished] = await chrome.scripting.executeScript({
          target: docTarget,
          args: [runId],
          func: id => globalThis.PageWeave.automation.end(id)
        }).catch(() => []);
        if (!finished?.result) {
          throw new Error('运行期间原网页发生了跳转或刷新，本次结果已丢弃。');
        }
        const endInfo = finished.result;
        const stopped = !!endInfo.stopped || activeRun.stopping;
        const pageData = {
          ...(packet?.result || {}),
          options,
          tappedResponses: [
            ...(Array.isArray(packet?.result?.tappedResponses) ? packet.result.tappedResponses : []),
            ...(endInfo.tappedResponses || [])
          ],
          tapCount: endInfo.tapCount || 0,
          tapLimits: endInfo.tapLimits || [],
          stopped,
          title: endInfo.title || probed.title || url,
          url: endInfo.url || url,
          capturedAt: Date.now()
        };
        onProgress?.('正在整理提取结果…');
        const extracted = await project.extract(pageData);
        const result = {...extracted,taskState:extracted?.taskState||pageData.taskState||null};
        if (keywords.length > 1) {
          aggregate ??= { rows: [], posts: [], notices: [], metrics: [], taskState: null, preview:!!result.preview };
          aggregate.rows.push(...(result.rows || []));
          aggregate.posts.push(...(result.posts || []));
          aggregate.notices.push(...(result.notices || []));
          aggregate.metrics = result.metrics || aggregate.metrics;
          aggregate.taskState = result.taskState || aggregate.taskState;
          aggregate.stopped = stopped;
          aggregate.page = { title: pageData.title, url: pageData.url, capturedAt: pageData.capturedAt };
          if (stopped || result.taskState?.reason || result.taskState?.blocked) {
            noticesExtra.push('关键词 ' + (index + 1) + '/' + total + ' 后结束：' + (result.taskState?.reason || '已提前结束运行。'));
            break;
          }
        } else {
          lastPacket = pageData;
          lastEnd = { result, stopped };
        }
      }
    } catch (error) {
      if (!aggregate) throw error;
      aggregate.stopped=true;
      noticesExtra.push(error.message||'后续关键词运行中断。');
    }
    if (aggregate) {
      project.mergeSearch?.(aggregate);
      const notices = [...new Set([...noticesExtra, ...aggregate.notices])];
      if (aggregate.stopped) notices.unshift('已提前结束运行，以下为结束前已采集的数据。');
      return { ...aggregate, notices };
    }
    const { result, stopped } = lastEnd;
    const notices = [...(lastPacket.tapLimits || []), ...(result?.notices || [])];
    if (stopped) notices.unshift('已提前结束运行，以下为结束前已采集的数据。');
    return {
      ...result,
      notices,
      page: { title: lastPacket.title, url: lastPacket.url, capturedAt: lastPacket.capturedAt },
      stopped,
      taskState: result.taskState || null
    };
  } finally {
    chrome.runtime.onMessage.removeListener(listener);
    if (activeRun.docTarget) {
      await chrome.scripting.executeScript({
        target: activeRun.docTarget,
        args: [runId],
        func: id => globalThis.PageWeave?.automation?.end(id)
      }).catch(() => {});
      if (tapChannel) {
        await chrome.scripting.executeScript({
          target: activeRun.docTarget,
          world: 'MAIN',
          args: [tapChannel],
          func: ch => {
            try {
              const b = new BroadcastChannel(ch);
              b.postMessage({ kind: 'uninstall' });
              b.close();
            } catch { /* ignore */ }
          }
        }).catch(() => {});
      }
    }
    activeRun = null;
  }
}
