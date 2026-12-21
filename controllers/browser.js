import { requestResource } from '../services/resource.js';
export function registerController(service) {
  // Keep all writes ordered, including tab events that race with stop/delete.
  let queue = Promise.resolve();
  function enqueue(task) {
    const result = queue.then(task);
    queue = result.catch(error => console.error('PageWeave', error));
    return result;
  }

  // Let redirect chains settle without stalling other tabs or recording controls.
  const checks = new Map();
  service.recheck = (tabId, delay) => {
    if (checks.has(tabId)) return;
    const timer = setTimeout(() => {
      checks.delete(tabId);
      enqueue(async () => {
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (tab) await service.continueTab(tab);
      });
    }, delay);
    checks.set(tabId,timer);
  };

  chrome.action.onClicked.addListener(tab => {
    // Opening the side panel requires the original user gesture.
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() =>
      chrome.tabs.create({ url: chrome.runtime.getURL('panel/index.html') })
    );
    enqueue(() => service.actionClicked(tab));
  });

  // Use tab relationships only. Do not retain navigation URLs from this API.
  function targetCreated({ sourceTabId, tabId }) {
    enqueue(async () => {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab) await service.noteChild({ ...tab, openerTabId: sourceTabId });
    });
  }
  function documentReady({ tabId, frameId }) {
    if (frameId === 0) enqueue(() => service.documentReady(tabId));
  }
  function registerNavigation() {
    const event = chrome.webNavigation?.onCreatedNavigationTarget;
    if (event && !event.hasListener(targetCreated)) event.addListener(targetCreated);
    const loaded = chrome.webNavigation?.onDOMContentLoaded;
    if (loaded && !loaded.hasListener(documentReady)) loaded.addListener(documentReady);
  }
  registerNavigation();
  chrome.permissions.onAdded.addListener(registerNavigation);

  chrome.tabs.onCreated.addListener(tab => {
    if (tab.openerTabId != null) enqueue(() => service.noteChild(tab));
  });
  chrome.tabs.onActivated.addListener(({ tabId }) => enqueue(() => service.activate(tabId)));
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === 'complete') enqueue(() => service.continueTab(tab));
    else if (change.url && tab.status==='complete') enqueue(()=>service.checkWebpage(tabId));
  });
  chrome.tabs.onRemoved.addListener(tabId => enqueue(() => service.closeTab(tabId)));
  chrome.runtime.onStartup.addListener(() => enqueue(() => service.reconcile()));
  chrome.runtime.onInstalled.addListener(() => enqueue(() => service.reconcile()));

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message?.type === 'projectCheckpoint' || message?.type === 'projectProgress' || message?.type === 'projectLiveTap') return false;
    if (message.type === 'resourceGET' && sender.url === chrome.runtime.getURL('network/index.html')) {
      requestResource(message).then(data => respond({ok:true,data}), error => respond({ok:false,error:error.message}));
      return true;
    }
    const fromPanel = sender.url === chrome.runtime.getURL('panel/index.html');
    const fromNetwork = sender.url === chrome.runtime.getURL('network/index.html');
    const run = () => {
      if (message.type === 'traceBatch' && fromNetwork) return service.traceBatch(message);
      if (message.type === 'saveNetwork' && fromNetwork) return service.assignNetwork(message);
      if (message.type === 'removeNetwork' && fromPanel) return service.assignNetwork({...message,rows:[]});
      if (message.type === 'restored' && sender.tab && sender.frameId === 0) {
        return service.resume(sender, message.sessionId);
      }
      if (message.type === 'leftWebpage' && sender.tab && sender.frameId === 0) {
        return service.leftWebpage(sender.tab.id,message.sessionId,message.windowId);
      }
      if (message.type === 'capture' && sender.tab && sender.frameId === 0) {
        return service.ingest(sender, message);
      }
      if (!fromPanel) throw new Error('无效的操作来源');
      switch (message.type) {
        case 'newWebpage': return service.newWebpage(message);
        case 'begin':
        case 'pause':
        case 'continue':
        case 'end': return service.record(message);
        case 'frames': return service.toggleFrames(message.id,message.enabled);
        case 'samples': return service.toggleSamples(message.id,message.enabled);
        case 'attachCurrent': return service.attachCurrent(message.id, message.tabId);
        case 'follow': return service.follow(message.id, message.scope);
        case 'screenshot': return service.screenshot(message.id, message.tabId, message.pageId);
        case 'joinNext': return service.joinNext(message.id);
        case 'stop': return service.stop(message.id);
        case 'remove': return service.remove(message.id);
        case 'refresh': return service.refresh(message.id);
        case 'restart': return service.restart(message.id, message.tabId);
        default: throw new Error('未知操作');
      }
    };
    enqueue(run).then(data => respond({ ok: true, data }), e => respond({ ok: false, error: e.message }));
    return true;
  });
}
