(() => {
  const app = globalThis.PageWeave;
  const { describe, allowed, selector, clean, url } = app.dom;
  const excluded = '[data-private],.pw-private,[hidden],[aria-hidden=true],input[type=hidden],input[type=file],input[type=password],[contenteditable]:not([contenteditable=false])';
  const interactive = 'a,button,select,textarea,input,summary,[role=button],[role=tab],[role=combobox],[aria-expanded]';
  const region = 'dialog,[role=dialog],[role=menu],article,li,tr,section,form,[role=listitem]';

  function state(node, includeStructure) {
    const dialogs = Array.from(document.querySelectorAll('dialog[open],[role=dialog],[role=menu],[role=listbox]'))
      .filter(n => allowed(n) && n.getClientRects().length).slice(0, 6);
    const result = {
      at: Date.now(), url: url(location.href), scroll: [Math.round(scrollX),Math.round(scrollY)],
      height: document.documentElement.scrollHeight,
      targetPresent: node.isConnected,
      expanded: node.getAttribute('aria-expanded'), selected: node.getAttribute('aria-selected'),
      overlays: dialogs.map(n => selector(n))
    };
    if (!includeStructure) return result;
    const scope = dialogs.at(-1) || (node.isConnected && (node.closest(region) || node.parentElement));
    if (scope && allowed(scope)) {
      const dom = app.structure(scope, 120, 6500);
      Object.assign(result, { selector: selector(scope), html: dom.html, truncated: dom.truncated });
    }
    return result;
  }

  app.createInteractions = ({ log, flush, sendNow, outsidePage = () => false }) => {
    let pending, timer, contexts = 0, last = null;
    let positions = new WeakMap();
    function finish(reason) {
      clearTimeout(timer);
      if (!pending) return;
      const { node, actionId, detailed, dispatchEnd } = pending;
      pending = null;
      flush();
      log('result', { actionId, reason, dispatchEnd, after: outsidePage() ? {targetPresent:false,overlays:[],leftPage:true} : state(node, detailed) });
    }
    function bubbled(event) {
      if (pending?.event === event) pending.dispatchEnd = performance.timeOrigin+performance.now();
    }
    function action(event) {
      const dispatchStart = performance.timeOrigin+performance.now();
      if (!event.isTrusted || !(event.target instanceof Element) || event.target.closest(excluded)) return;
      const origin = event.composedPath().find(node => node instanceof Element) || event.target;
      for (const node of event.composedPath()) {
        if (node instanceof Element && node.matches(excluded)) return;
      }
      const target = origin.closest(interactive) || origin;
      if (target.closest(excluded)) return;
      finish('next-action');
      flush();
      const at = event.via ? event.at : Date.now();
      const actionId = crypto.randomUUID();
      const detailed = contexts++ < 50;
      const field = target.matches('textarea,input,select');
      const info = field ? { tag: target.localName, selector: selector(target),
        label: clean(target.getAttribute('aria-label') || target.getAttribute('placeholder'), 80) } :
        describe(target.matches('form') ? event.submitter || target : target);
      const before = state(target, detailed);
      last = { actionId, at };
      pending = { node: target, actionId, detailed, event };
      const type=event.type==='auxclick'?'click':event.type;
      log(type, {
        actionId, at, dispatchStart, pagePath:before.url,
        target: { ...info, xpath:app.dom.xpath(target), ...app.components.locator(target), ...app.livePath(target) }, before, detailLimited: !detailed,
        destination: url(target.closest('a[href]')?.href),
        ...(type === 'click' ? { x:event.clientX, y:event.clientY, button:event.button,
          via:event.via || event.type, inferred:!!event.via } : {})
      });
      // Commit the small leading event before a navigation can unload this document.
      sendNow();
      timer = setTimeout(() => { finish('delay'); sendNow(); }, 700);
    }
    function startScroll(node) {
      if (!node.isConnected || node.closest(excluded)) return null;
      const stamp = { actionId:crypto.randomUUID(), at:Date.now() };
      if (!pending) last = stamp;
      return stamp;
    }
    function scroll(node,stamp) {
      if (!stamp || !node.isConnected || node.closest(excluded)) return;
      const after = { left: Math.round(node.scrollLeft), top: Math.round(node.scrollTop), height: node.scrollHeight };
      const before = positions.get(node) || null;
      positions.set(node, after);
      log('scroll', { ...stamp, finishedAt:Date.now(), pagePath:url(location.href), container: selector(node),
        location:{ ...app.components.locator(node), ...app.livePath(node) }, before, after, ...after });
    }
    function reset() {
      clearTimeout(timer);
      pending = last = null;
      contexts = 0;
      positions = new WeakMap();
      const root = document.scrollingElement;
      if (root) positions.set(root, { left: root.scrollLeft, top: root.scrollTop, height: root.scrollHeight });
    }
    return { action, bubbled, startScroll, scroll, finish, reset, recent: () => last && Date.now() - last.at < 4000 ? last.actionId : null };
  };
})();
