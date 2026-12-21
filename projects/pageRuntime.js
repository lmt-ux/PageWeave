(() => {
  const app = globalThis.PageWeave ??= {};
  // A previous side panel may have closed before its stop message arrived.
  app.automation?.stop?.();
  let current = null;

  function wakeTimers(state) {
    if (!state) return;
    for (const wake of [...state.waiters]) wake();
    state.waiters.clear();
  }

  function wakePause(state) {
    if (!state) return;
    for (const wake of [...state.pauseWaiters]) wake();
    state.pauseWaiters.clear();
  }

  function summarizePacket(pkt) {
    const label = (pkt.method || 'GET') + ' ' + (pkt.pathname || '/');
    const root = pkt.data;
    if (!root || typeof root !== 'object') return label;
    const candidates = Array.isArray(root) ? [root] : [
      root.data?.list, root.data?.items, root.data?.records, root.data?.replies, root.data?.rows,
      root.result?.list, root.result?.items, root.result?.records, root.list, root.items, root.records, root.rows
    ];
    const arr = candidates.find(a => Array.isArray(a) && a.length);
    if (!arr) return label;
    const first = arr[0];
    let hint = '';
    if (first && typeof first === 'object') {
      const val = first.title || first.name || first.subject || first.content?.message || first.desc || first.id || first.order_id;
      if (val != null) hint = ' · ' + String(val).replace(/\s+/g, ' ').trim().slice(0, 36);
    }
    return label + ' (' + arr.length + ' 项' + hint + ')';
  }

  function closeTap(state) {
    if (state?.liveTapTimer) {
      clearTimeout(state.liveTapTimer);
      state.liveTapTimer = null;
    }
    if (!state?.tapBus) return;
    try {
      state.tapBus.postMessage({ kind: 'uninstall' });
      state.tapBus.close();
    } catch { /* already closed */ }
    state.tapBus = null;
  }

  function begin(id, options = {}, meta = {}) {
    if (current) {
      current.stopped = true;
      current.paused = false;
      wakeTimers(current);
      wakePause(current);
      closeTap(current);
    }
    const state = {
      id,
      task:meta.task||null,
      options: { ...options },
      paused: false,
      stopped: false,
      phase: '',
      waiters: new Set(),
      pauseWaiters: new Set(),
      tapBus: null,
      tapPackets: [],
      tapTotal: 0,
      tapLimits: [],
      earlyClaimed: false,
      liveSamples: [],
      liveTapTimer: null
    };
    function emitLiveTap() {
      state.liveTapTimer = null;
      if (current !== state) return;
      try {
        const sent = chrome.runtime?.sendMessage?.({
          type: 'projectLiveTap',
          runId: state.id,
          count: state.tapTotal,
          samples: [...state.liveSamples]
        });
        if (sent?.catch) sent.catch(() => {});
      } catch { /* ignore */ }
    }
    if (meta?.tapChannel && typeof BroadcastChannel === 'function') {
      const bus = new BroadcastChannel(meta.tapChannel);
      bus.onmessage = event => {
        if (current !== state) return;
        const msg = event?.data;
        if (msg?.kind === 'early-claimed') {
          state.earlyClaimed = true;
          return;
        }
        if (msg?.kind === 'packet' && msg.packet) {
          state.tapTotal++;
          const summary = summarizePacket(msg.packet);
          state.liveSamples = [summary, ...state.liveSamples.filter(s => s !== summary)].slice(0, 3);
          if (!state.liveTapTimer) state.liveTapTimer = setTimeout(emitLiveTap, 220);
          if (state.tapPackets.length < 1000) {
            const cleanUrl = app.dom?.url ? app.dom.url(msg.packet.url) : msg.packet.url;
            state.tapPackets.push({ ...msg.packet, url: cleanUrl || msg.packet.url });
          }
        } else if (msg?.kind === 'limit' && msg.reason && !state.tapLimits.includes(msg.reason)) {
          state.tapLimits.push(String(msg.reason).slice(0, 160));
        }
      };
      state.tapBus = bus;
    }
    current = state;
    return true;
  }

  function pause(id) {
    if (!current || (id && current.id !== id) || current.stopped) return false;
    current.paused = true;
    return true;
  }

  function resume(id) {
    if (!current || (id && current.id !== id) || current.stopped) return false;
    current.paused = false;
    wakePause(current);
    return true;
  }

  function stop(id) {
    if (!current || (id && current.id !== id)) return false;
    current.stopped = true;
    current.paused = false;
    wakeTimers(current);
    wakePause(current);
    return true;
  }

  async function end(id) {
    const state = current && (!id || current.id === id) ? current : null;
    if (state?.tapBus && !state.stopped) {
      await new Promise(r => setTimeout(r, 50));
    }
    const stopped = !!state?.stopped;
    const tappedResponses = state ? state.tapPackets.splice(0) : [];
    const tapCount = state?.tapTotal || 0;
    const tapLimits = state ? [...state.tapLimits] : [];
    if (state) {
      state.paused = false;
      wakeTimers(state);
      wakePause(state);
      closeTap(state);
      current = null;
    }
    const clean = app.dom?.clean || (s => String(s ?? '').trim().slice(0, 200));
    const url = app.dom?.url || (u => u);
    return {
      stopped,
      title: clean(document.title, 200) || location.hostname,
      url: url(location.href),
      tappedResponses,
      tapCount,
      tapLimits
    };
  }

  // Await the extension panel's IndexedDB transaction before moving to the next item.
  async function persist(part) {
    const state=current;
    if (!state?.task) return;
    const reply=await chrome.runtime.sendMessage({type:'projectCheckpoint',runId:state.id,part});
    if (!reply?.ok) {
      stop(state.id);
      throw new Error(reply?.error || '任务中心连接已中断，已停止本页采集。');
    }
  }
  function blocked() {
    if (/^\/(?:login|captcha|verify|security-check)(?:\/|$)/i.test(location.pathname)) return true;
    const visible=e=>e.getClientRects().length && getComputedStyle(e).visibility!=='hidden';
    if ([...document.querySelectorAll('.login-container, .login-mask, .login-modal, #captcha, .captcha-container, .verify-dialog, .security-verify')].some(visible)) return true;
    return [...document.querySelectorAll('[role=alert],[role=dialog],.error-page,.error-container,.reds-toast,.verify-container')].some(
      el=>visible(el) && /登录失效|请先登录|重新登录|操作频繁|访问受限|安全验证|人机验证|验证码|访问异常|请求过多|拒绝访问/.test(el.textContent.slice(0,1500)));
  }
  function stopped() {
    return !!current?.stopped;
  }

  function paused() {
    return !!current?.paused && !current?.stopped;
  }

  function options() {
    return current?.options || {};
  }

  function tapCount() {
    return current?.tapTotal || 0;
  }

  function tapped() {
    return current ? [...current.tapPackets] : [];
  }

  function drainTapped() {
    return current ? current.tapPackets.splice(0) : [];
  }

  async function checkpoint() {
    const state = current;
    if (!state || state.stopped) return false;
    while (state.paused && !state.stopped) {
      await new Promise(resolve => {
        const wake = () => {
          state.pauseWaiters.delete(wake);
          resolve();
        };
        state.pauseWaiters.add(wake);
      });
    }
    return !state.stopped;
  }

  function progress(text) {
    if (!current) return;
    const msg = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    current.phase = msg;
    try {
      const sent = chrome.runtime?.sendMessage?.({ type: 'projectProgress', runId: current.id, text: msg });
      if (sent?.catch) sent.catch(() => {});
    } catch { /* Detached or test context without runtime messaging. */ }
  }

  async function sleep(ms = 300) {
    const state = current;
    if (!(await checkpoint())) return false;
    const duration = Math.max(0, Math.min(Number(ms) || 0, 15000));
    if (!duration || state?.stopped) return !state?.stopped;
    await new Promise(resolve => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        state?.waiters.delete(done);
        resolve();
      };
      state?.waiters.add(done);
      timer = setTimeout(done, duration);
    });
    return checkpoint();
  }

  async function waitFor(predicate, { timeout = 3500, interval = 120 } = {}) {
    let elapsed = 0;
    const limit = Math.max(100, Math.min(timeout, 20000));
    while (await checkpoint()) {
      try {
        const value = predicate();
        if (value) return value;
      } catch { /* Ignore transient DOM mutations while waiting. */ }
      if (elapsed >= limit) break;
      const step = Math.min(interval, Math.max(40, limit - elapsed));
      const t0 = Date.now();
      if (!(await sleep(step))) break;
      elapsed += Math.max(step, Date.now() - t0);
    }
    return null;
  }

  async function waitForTap(sinceCount = tapCount(), { timeout = 3000, settle = 40 } = {}) {
    const hit = await waitFor(() => tapCount() > sinceCount, { timeout, interval: 90 });
    if (hit && settle > 0 && !stopped()) await sleep(settle);
    return tapCount() > sinceCount;
  }

  // Locate the main inner scrollable container (e.g. AntD/Element virtual table or SPA pane)
  // when the top-level window itself does not scroll.
  function findScrollContainer() {
    let best = null;
    let bestArea = 0;
    const candidates = document.querySelectorAll(
      'main,[role="grid"],[role="table"],[role="listbox"],[class*="virtual"],[class*="scroll"],[class*="table-body"],[class*="list"],div,section'
    );
    let checked = 0;
    for (const el of candidates) {
      if (++checked > 800) break;
      const ch = el.clientHeight, cw = el.clientWidth;
      if (ch < 120 || cw < 160 || el.scrollHeight <= ch + 32) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (!/^(?:auto|scroll|overlay)$/.test(style.overflowY)) continue;
      const area = cw * ch;
      const hasRoom = el.scrollTop + ch < el.scrollHeight - 4;
      const score = area * (hasRoom ? 2 : 0.5);
      if (score > bestArea) {
        bestArea = score;
        best = el;
      }
    }
    return best;
  }

  async function scrollStep({ container = null, distance = 0, pause: delay = 650, autoContainer = true } = {}) {
    if (!(await checkpoint())) return { moved: false, top: scrollY, height: document.documentElement.scrollHeight };
    let target = container instanceof Element ? container : null;
    if (!target) {
      const root = document.scrollingElement || document.documentElement;
      const rootCanScroll = root.scrollHeight > innerHeight + 24 &&
        scrollY + innerHeight < root.scrollHeight - 4 &&
        getComputedStyle(document.body).overflowY !== 'hidden';
      if (!rootCanScroll && autoContainer) {
        target = findScrollContainer();
      }
    }
    const box = target || (document.scrollingElement || document.documentElement);
    const step = distance || Math.max(420, Math.floor((target ? box.clientHeight : innerHeight) * 0.85));
    const beforeTop = target ? box.scrollTop : scrollY;
    const beforeHeight = box.scrollHeight;
    if (target) box.scrollTop += step;
    else window.scrollBy(0, step);
    await sleep(delay);
    const afterTop = target ? box.scrollTop : scrollY;
    const afterHeight = box.scrollHeight;
    return {
      moved: Math.abs(afterTop - beforeTop) > 2 || afterHeight > beforeHeight,
      top: afterTop,
      height: afterHeight,
      innerContainer: !!target
    };
  }

  async function scrollToNode(node, delay = 450) {
    if (!(await checkpoint()) || !(node instanceof Element) || !node.isConnected) return false;
    node.scrollIntoView({ behavior: 'instant', block: 'start' });
    await sleep(delay);
    return !stopped();
  }

  async function clickSafe(node, delay = 320) {
    if (!(await checkpoint()) || !(node instanceof HTMLElement) || !node.isConnected) return false;
    if (app.dom && !app.dom.allowed(node)) return false;
    if (node.matches('input[type=submit],button[type=submit],a[target=_blank]')) return false;
    if (node.tagName === 'A') {
      const href = (node.getAttribute('href') || '').trim();
      if (href && !href.startsWith('#') && !/^javascript:\s*void\(0\)\s*;?$/i.test(href)) return false;
    }
    node.scrollIntoView({ behavior: 'instant', block: 'center' });
    node.click();
    if (delay > 0) await sleep(delay);
    return !stopped();
  }

  function isDisabledTrigger(el) {
    if (!(el instanceof HTMLElement) || !el.isConnected || !el.getClientRects().length) return true;
    if (el.matches(':disabled,[disabled],[aria-disabled="true"]')) return true;
    const cls = (el.className || '') + ' ' + (el.parentElement?.className || '');
    if (/\b(?:disabled|is-disabled|ant-pagination-disabled|arco-pagination-item-disabled|t-is-disabled)\b/i.test(cls)) {
      return true;
    }
    return getComputedStyle(el).pointerEvents === 'none' || getComputedStyle(el).visibility === 'hidden';
  }

  async function clickNextPage({ selector = '', pause: delay = 500 } = {}) {
    if (!(await checkpoint())) return false;
    if (selector) {
      for (const el of document.querySelectorAll(selector)) {
        if (!isDisabledTrigger(el)) return clickSafe(el, delay);
      }
      return false;
    }
    const presetSelectors = [
      '.ant-pagination-next:not(.ant-pagination-disabled) button',
      '.ant-pagination-next:not(.ant-pagination-disabled)',
      '.el-pagination button.btn-next:not(:disabled)',
      '.arco-pagination-item-next:not(.arco-pagination-item-disabled)',
      '.t-pagination__btn-next:not(.t-is-disabled)',
      'button[aria-label*="下一页" i]',
      'button[aria-label*="next page" i]',
      '[role="button"][aria-label*="下一页" i]',
      'a[rel="next"]'
    ];
    for (const sel of presetSelectors) {
      for (const el of document.querySelectorAll(sel)) {
        if (!isDisabledTrigger(el)) {
          if (el.tagName === 'A' && el.getAttribute('href') && !el.getAttribute('href').startsWith('#')) {
            // Allow same-origin SPA pagination links without target=_blank
            el.scrollIntoView({ behavior: 'instant', block: 'center' });
            el.click();
            if (delay > 0) await sleep(delay);
            return !stopped();
          }
          return clickSafe(el, delay);
        }
      }
    }
    const labelPattern = /^(?:下一页|下页|下一页\s*[>»›]|加载更多|查看更多|显示更多|next|next\s*page|next\s*[>»›]|load\s*more|show\s*more)$/i;
    for (const el of document.querySelectorAll('button,[role="button"],a')) {
      if (isDisabledTrigger(el)) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text.length <= 16 && labelPattern.test(text)) {
        el.scrollIntoView({ behavior: 'instant', block: 'center' });
        el.click();
        if (delay > 0) await sleep(delay);
        return !stopped();
      }
    }
    return false;
  }

  function earlyClaimed() {
    return !!current?.earlyClaimed;
  }

  app.automation = {
    begin, pause, resume, stop, end,
    stopped, paused, checkpoint, options, progress, blocked, persist, task:()=>current?.task,
    tapCount, tapped, drainTapped, waitForTap, earlyClaimed,
    findScrollContainer, clickNextPage,
    sleep, waitFor, scrollStep, scrollToNode, clickSafe
  };
})();
