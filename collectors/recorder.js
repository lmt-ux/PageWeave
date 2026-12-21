(() => {
  const app = globalThis.PageWeave;
  const { url, allowed, text } = app.dom;
  function createRecorder(sessionId, windowId, since, single) {
    const boundPath=app.dom.webpagePath();
    const outsidePage=()=>single && boundPath!==app.dom.webpagePath();
    const controller = new AbortController();
    const resources = app.observeResources(since);
    const journal = app.createJournal();
    let latestActionId = null;
    const fragments = app.components.createBuffer();
    let observedRoots = new Set();
    let lastScan = 0;
    const options = { signal: controller.signal, capture: true, passive: true };
    let pageId, startedAt, previousURL, lastSnapshot, lastResources, awaitingContent;
    let events = [], apiSamples = [], dirty = true;
    let sampleBus = null;
    let sampleTimer;
    function stopSampling() {
      clearTimeout(sampleTimer);
      sampleTimer = null;
      if (!sampleBus) return;
      try { sampleBus.postMessage({kind:'uninstall'}); } catch { /* Document closed. */ }
      sampleBus.close();
      sampleBus = null;
    }
    function setSampling(enabled) {
      if (!enabled) {
        stopSampling();
        apiSamples = [];
        return '';
      }
      if (sampleBus) return '';
      if (outsidePage() || controller.signal.aborted || typeof BroadcastChannel !== 'function') return null;
      const channel = '__pw_rec_' + crypto.randomUUID();
      const bus = new BroadcastChannel(channel);
      sampleBus = bus;
      bus.onmessage = ev => {
        if (bus !== sampleBus || outsidePage() || controller.signal.aborted) return;
        if (ev.data?.kind === 'uninstalled') {
          stopSampling();
          log('sampler', {state:'expired'});
          sendEvents();
          return;
        }
        if (ev.data?.kind === 'limit') {
          log('sampler', {state:'limit'});
          sendEvents();
          return;
        }
        const pkt = ev.data?.kind === 'packet' ? ev.data.packet : null;
        if (!pkt || apiSamples.length >= 200) return;
        try {
          const path = url(pkt.url);
          if (!path) return;
          const omitted = ['large','invalid','empty','unavailable'].includes(pkt.omitted) ? pkt.omitted : null;
          const rawJson = omitted ? '' : JSON.stringify(pkt.data);
          if (!omitted && (!rawJson || rawJson.length > 131072)) return;
          apiSamples.push({
            requestId: 'tap-' + crypto.randomUUID(),
            at: pkt.startedAt || pkt.at,
            ms: pkt.durationMs || 0,
            method: pkt.method || 'GET',
            status: pkt.status || 200,
            path,
            queryKeys: Object.keys(pkt.query || {}),
            decodedBytes: new Blob([rawJson]).size,
            rawJson, omitted
          });
          // Flush independently of clicks and periodic snapshots.
          if (!sampleTimer) sampleTimer = setTimeout(() => {
            sampleTimer = null;
            if (!controller.signal.aborted && apiSamples.length && !outsidePage()) sendEvents();
          }, 100);
        } catch { /* Ignore malformed messages. */ }
      };
      return channel;
    }
    const scrolls = new Map();
    let added = 0, removed = 0, changed = 0, samples = [];
    let transition = 'navigation';
    const interactions = app.createInteractions({ log, flush: flushChanges, sendNow: sendEvents, outsidePage });
    let timer, closing = false;
    // Virtualized lists recycle the same DOM nodes as the user scrolls.
    // Retain distinct values seen across snapshots of a single route.
    const seenRows = new Map();
    let accumulatedSize = 0;
    let rowsLimited = false;
    let listTimer, listRules = [], rowsChanged = false;
    let listRoots = [];
    function scheduleRows() {
      if (listTimer || !listRules.length || rowsLimited || closing) return;
      listTimer = setTimeout(() => {
        listTimer = null;
        if (controller.signal.aborted || previousURL !== location.href || !document.body) return;
        // Reuse known selectors while rows are recycled between full snapshots.
        const groups = listRules.map(rule => app.lists.extract(rule, 200));
        const previousSize = seenRows.size;
        accumulate({groups, capturedAt:Date.now(), limits:[]});
        if (seenRows.size !== previousSize) rowsChanged = true;
      }, 240);
    }
    function accumulate(snapshot) {
      for (const group of snapshot.groups) {
        for (const row of group.rows) {
          const signature = app.quality.identity(group.rule, row);
          const existing = seenRows.get(signature);
          const delta = JSON.stringify(row).length - (existing ? JSON.stringify(existing.row).length : 0);
          if ((!existing && seenRows.size >= 1500) || accumulatedSize + delta > 1000000) {
            rowsLimited = true;
            break;
          }
          accumulatedSize += delta;
          seenRows.set(signature, {
            firstSeen: existing?.firstSeen ?? snapshot.capturedAt, lastSeen: snapshot.capturedAt,
            category: group.rule.category, selector: group.rule.selector, row
          });
        }
      }
      snapshot.collectedRows = Array.from(seenRows.values());
      if (rowsLimited) snapshot.limits.push('本页累积列表已达 1500 条或 100 万字符上限');
    }
    function log(type, data = {}) {
      if (data.actionId && type !== 'result') latestActionId = data.actionId;
      if (events.length < 200) events.push({ type, at: Date.now(), ...data });
      else if (events.length === 200) events.push({ type: 'overflow', at: Date.now() });
    }
    function beginPage() {
      clearTimeout(listTimer);
      listTimer = null;
      listRules = [];
      listRoots = [];
      rowsChanged = false;
      seenRows.clear();
      fragments.reset();
      journal.reset();
      latestActionId = null;
      accumulatedSize = 0;
      rowsLimited = false;
      previousURL = location.href;
      pageId = crypto.randomUUID();
      startedAt = Date.now();
      lastSnapshot = 0;
      awaitingContent = true;
      interactions.reset();
      dirty = true;
      log('page', { path: url(previousURL) });
    }
    function finalRows() {
      return rowsChanged ? {collectedRows:Array.from(seenRows.values())} : {};
    }
    function sendEvents(leaving = false) {
      if (!lastSnapshot) return;
      send({ type: 'capture', sessionId, pageId, startedAt, events, ...(leaving ? finalRows() : {}) });
      events = [];
    }
    function scroll(event) {
      if (outsidePage()) return;
      const node = event.target === document ? document.scrollingElement : event.target;
      if (!(node instanceof Element)) return;
      let pending=scrolls.get(node);
      if (!pending) {
        const stamp=interactions.startScroll(node);
        if (!stamp) return;
        pending={stamp};
        scrolls.set(node,pending);
      }
      clearTimeout(pending.timer);
      pending.timer=setTimeout(()=>{
        if (!scrolls.delete(node) || controller.signal.aborted) return;
        mutations(observer.takeRecords());
        interactions.scroll(node,pending.stamp);
        sendEvents();
      },180);
    }
    function mutations(batches) {
      if (outsidePage()) return;
      journal.collect(batches, interactions.recent());
      if (lastSnapshot && !closing && journal.needsFlush()) {
        send({ type:'capture', sessionId, pageId, startedAt, events });
        events = [];
      }
      fragments.collect(batches);
      for (const batch of batches) {
        if (batch.type === 'childList') {
          added += batch.addedNodes.length;
          removed += batch.removedNodes.length;
          if (samples.length < 3) {
            for (const node of batch.addedNodes) {
              if (samples.length >= 3) break;
              if (allowed(node)) {
                const sample = text(node, 100);
                if (sample) samples.push(sample);
              }
            }
          }
        } else changed++;
      }
      if (batches.length) dirty = true;
      if (batches.some(batch => (batch.type !== 'attributes' || ['src','href'].includes(batch.attributeName)) &&
          listRoots.some(root => root.contains(batch.target)))) scheduleRows();
    }
    const observer = new MutationObserver(mutations);
    const watchOptions = {
      childList: true, subtree: true, characterData: true, attributes: true,
      characterDataOldValue: true, attributeOldValue: true
    };
    function observeRoots() {
      if (!document.body || Date.now() - lastScan < 1000) return;
      lastScan = Date.now();
      const roots = new Set(app.components.roots().found);
      const removedRoots = [...observedRoots].filter(root => !roots.has(root));
      if (removedRoots.length) {
        mutations(observer.takeRecords());
        observer.disconnect();
        observer.observe(document, watchOptions);
        for (const root of removedRoots) root.removeEventListener('scroll', scroll, true);
      }
      for (const root of roots) {
        if (removedRoots.length || !observedRoots.has(root)) observer.observe(root, watchOptions);
        if (!observedRoots.has(root)) {
          root.addEventListener('scroll', scroll, options);
          dirty = true;
        }
      }
      observedRoots = roots;
    }
    function flushChanges() {
      mutations(observer.takeRecords());
      for (const [node,pending] of scrolls) {
        clearTimeout(pending.timer);
        interactions.scroll(node,pending.stamp);
      }
      scrolls.clear();
      if (added || removed || changed) {
        log('mutation', { added, removed, changed, samples, previousActionId: interactions.recent() });
        added = removed = changed = 0;
        samples = [];
      }
    }
    function packet(force = false) {
      flushChanges();
      const due = Date.now() - lastSnapshot > (awaitingContent ? 900 : 6000);
      let snapshot = null;
      if (force || !lastSnapshot || (due && (dirty || resources.count() !== lastResources))) {
        snapshot = app.snapshot(resources);
        if (lastSnapshot && dirty) awaitingContent = false;
        snapshot.fragments = fragments.snapshot(snapshot.limits);
        listRules = snapshot.groups.map(group => group.rule);
        listRoots = listRules.map(rule => document.querySelector(rule.selector)?.parentElement).filter(Boolean);
        accumulate(snapshot);
        rowsChanged = false;
        lastSnapshot = snapshot.capturedAt;
        lastResources = resources.count();
        dirty = false;
      }
      const batch = {
        type: 'capture', pageId, sessionId, startedAt, snapshot, events,
        apiSamples: apiSamples.splice(0), transition, ...journal.drain()
      };
      events = [];
      return batch;
    }
    function send(batch) {
      if (!batch.changes) Object.assign(batch, journal.drain());
      if (!batch.apiSamples && apiSamples.length) batch.apiSamples = apiSamples.splice(0);
      if (!batch.snapshot && !batch.collectedRows && !batch.events.length && !batch.changes.length && !batch.skippedChanges && !batch.apiSamples?.length) return;
      batch.windowId = windowId;
      chrome.runtime.sendMessage(batch).then(response => {
        if (!response?.ok || response.data === false) disconnect();
      }).catch(disconnect);
    }
    // If a site navigates on pointerup, click may never be delivered.
    let down, release, recovered;
    function pointer(event) {
      if (!event.isTrusted || !event.isPrimary || event.button>1 || outsidePage()) return;
      const chain=event.composedPath(),origin=chain.find(n=>n instanceof Element);
      if (!origin) return;
      if (event.type==='pointerdown') {
        if (!lastSnapshot) tick(false);
        release=recovered=null;
        down={id:event.pointerId,node:origin,x:event.clientX,y:event.clientY};
        return;
      }
      const start=down;
      down=null;
      if (!start || event.pointerId!==start.id || origin!==start.node ||
          Math.hypot(start.x-event.clientX,start.y-event.clientY)>6) return;
      release={target:event.target,type:'click',button:event.button,isTrusted:event.isTrusted,
        via:'pointerup-navigation',at:Date.now(),clientX:event.clientX,clientY:event.clientY,
        composedPath:()=>chain};
    }
    function recoverActivation() {
      if (!release || Date.now()-release.at>600) return;
      recovered=release;
      release=null;
      interactions.action(recovered);
    }
    function handleInput(event) {
      if (!event.isTrusted) return;
      if (event.type==='click'||event.type==='auxclick') {
        if (event.type==='auxclick' && event.button!==1) return;
        if (recovered && Date.now()-recovered.at<600 && Math.hypot(event.clientX-recovered.clientX,event.clientY-recovered.clientY)<2) {recovered=null;return;}
      }
      if (outsidePage()) return;
      release=null;
      if (!lastSnapshot || (!single && previousURL!==location.href)) tick(false);
      if (!controller.signal.aborted) interactions.action(event);
    }
    function sample(force) {
      if (controller.signal.aborted || !document.body) return;
      if (previousURL!==location.href) recoverActivation();
      if (single && boundPath!==app.dom.webpagePath()) {
        interactions.finish('route-change');
        flushChanges();
        sendEvents(true);
        disconnect();
        chrome.runtime.sendMessage({type:'leftWebpage',sessionId,windowId}).catch(()=>{});
        return;
      }
      if (single && previousURL!==location.href) {
        previousURL=location.href;
        dirty=true;
      }
      if (previousURL !== location.href) {
        interactions.finish('route-change');
        flushChanges();
        sendEvents(true);
        events = [];
        transition = 'route';
        beginPage();
      }
      observeRoots();
      send(packet(force));
    }
    function tick(force = false) {
      try {
        sample(force);
      } catch (error) {
        disconnect();
        chrome.runtime.sendMessage({ type: 'capture', sessionId, windowId, error: String(error.message).slice(0, 200) })
          .catch(() => {});
      }
    }
    function disconnect() {
      if (controller.signal.aborted) return;
      app.lastPage = { pageId, href: previousURL };

      stopSampling();
      clearTimeout(listTimer);
      interactions.reset();
      controller.abort();
      observer.disconnect();
      resources.disconnect();
      clearInterval(timer);
      for (const pending of scrolls.values()) clearTimeout(pending.timer);
      scrolls.clear();
      chrome.runtime.onMessage.removeListener(onCommand);
      if (app.recorder?.id === sessionId) delete app.recorder;
    }
    function onCommand(message, sender, respond) {
      if (sender.id !== chrome.runtime.id || message.id !== sessionId) return;
      if (message.type === 'pageIdentity') {
        respond({ pageId: previousURL === location.href ? pageId : null, windowId,
          actionId:latestActionId, visible:document.visibilityState === 'visible' });
        return;
      }
      if (message.type === 'stopCapture' && message.windowId === windowId) {
        try {
          closing = true;
          interactions.finish('stop');
          if (single && boundPath!==app.dom.webpagePath()) {
            flushChanges();
            respond({sessionId,pageId,events,apiSamples:apiSamples.splice(0),...finalRows(),...journal.drain()});
          } else if (!single && previousURL !== location.href) {
            flushChanges();
            const oldEvents = { pageId, events, apiSamples: apiSamples.splice(0), ...finalRows(), ...journal.drain() };
            events = [];
            transition = 'route';
            beginPage();
            respond({ ...packet(true), oldEvents });
          } else respond(packet(true));
        } finally { disconnect(); }
      }
    }
    beginPage();
    observer.observe(document, watchOptions);
    window.addEventListener('pointerdown',pointer,options);
    window.addEventListener('pointerup',pointer,options);
    window.addEventListener('pointercancel',()=>{down=release=null;},options);
    window.navigation?.addEventListener('currententrychange',()=>{
      if (location.href!==previousURL) tick(true);
    },options);
    for (const type of ['click','auxclick','change','submit']) {
      window.addEventListener(type,handleInput,options);
      window.addEventListener(type, interactions.bubbled, { passive:true, signal:controller.signal });
    }
    for (const type of ['popstate','hashchange']) {
      window.addEventListener(type, () => setTimeout(() => tick(true), 0), options);
    }
    document.addEventListener('scroll', scroll, options);
    window.addEventListener('pagehide', event => {
      if (event.persisted) {
        // A back/forward-cache restore can skip the normal tab load events.
        window.addEventListener('pageshow', restored => {
          if (!restored.persisted || !chrome.runtime?.id) return;
          chrome.runtime.sendMessage({ type: 'restored', sessionId }).catch(() => {});
        }, { once: true });
      }
      try {
        recoverActivation();
        interactions.finish('pagehide');
        flushChanges();
        sendEvents();
        if (!outsidePage() && (!lastSnapshot || dirty)) send(packet(true));
      } finally { disconnect(); }
    }, options);
    chrome.runtime.onMessage.addListener(onCommand);
    timer = setInterval(tick, 1200);
    setTimeout(() => tick(true), 0);
    return { id: sessionId, windowId, tick, disconnect, setSampling };
  }
  app.start = (sessionId, refresh, windowId, since, single=false) => {
    if (!windowId) return;
    if (app.recorder?.id === sessionId && app.recorder.windowId === windowId) {
      if (refresh) app.recorder.tick(true);
      return;
    }
    app.recorder?.disconnect();
    app.recorder = createRecorder(sessionId, windowId, since, single);
  };
})();
