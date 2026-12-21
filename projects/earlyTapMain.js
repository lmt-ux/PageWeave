// Injected at document_start in MAIN world ONLY when the user runs a plugin
// with "重刷页面以捕获首屏接口" enabled. Buffers initial Page-1 JSON responses
// before any page script executes, then hands off to the active run channel.
(() => {
  if (typeof BroadcastChannel !== 'function') return;
  const origFetch = window.fetch;
  const XHRProto = XMLHttpRequest.prototype;
  const origOpen = XHRProto.open;
  const origSend = XHRProto.send;
  const cloneResponse = Response.prototype.clone;
  const readResponseText = Response.prototype.text;
  const getHeader = Headers.prototype.get;
  const xhrMeta = new WeakMap();

  const sensitivePath = /(?:^|\/)(?:auth|login|logout|oauth\w*|token|tokens|sessions?|password|verify|credential\w*|sso|payment|billing|wallet)(?:[./_-]|$)/i;
  const staticAsset = /\.(?:js|mjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|eot|mp4|webm|mp3|m3u8|ts|wasm)(?:$|\?)/i;
  const telemetryNoise = /(?:google-analytics|googletagmanager|doubleclick|sentry\.io|clarity\.ms|hm\.baidu\.com|mmstat\.com|bytegoofy|volces\.com\/monitor)|(?:^|\/)(?:telemetry|beacon|heartbeat|ping|healthz|metrics|log|logs|collect|track|stat|stats|report)(?:[./_-]|$)/i;
  const secretParam = /password|passwd|token|secret|auth|cookie|session|credential|signature|sign|w_rid|a_bogus|x-s|api[_-]?key|access[_-]?key|bearer|csrf|xsrf|jwt|code|otp/i;

  let active = true;
  let activated = false;
  let bc = null;
  let spec = null;
  let regex = null;
  let allowedMethods = new Set(['GET', 'POST']);
  let seq = 0;
  let totalBytes = 0;
  let limitNotified = false;
  const earlyQueue = [];

  const handoff = new BroadcastChannel('__pw_early_handoff__');

  function extractOperationName(body) {
    if (typeof body !== 'string' || body.length > 32768 || body[0] !== '{') return '';
    try {
      const parsed = JSON.parse(body);
      const op = parsed?.operationName;
      return typeof op === 'string' && /^[\w.-]{1,64}$/.test(op) ? op : '';
    } catch {
      return '';
    }
  }

  function sanitizeQuery(u) {
    const safe = {};
    let count = 0;
    for (const [k, v] of u.searchParams) {
      if (count >= 20) break;
      if (k.length > 40 || secretParam.test(k)) continue;
      if (v.length <= 48 && !/[A-Za-z0-9+/_=-]{32,}/.test(v)) {
        safe[k] = v;
        count++;
      }
    }
    return safe;
  }

  function precheckUrl(raw) {
    if (!raw) return null;
    try {
      const u = new URL(String(raw), location.href);
      if (!/^https?:$/.test(u.protocol)) return null;
      if (sensitivePath.test(u.pathname) || staticAsset.test(u.pathname)) return null;
      return u;
    } catch {
      return null;
    }
  }

  function matchesSpec(u, method) {
    if (!allowedMethods.has(method)) return false;
    const fullPath = u.origin + u.pathname;
    if (spec.all) return !telemetryNoise.test(fullPath);
    const hitInclude = spec.includes?.length &&
      spec.includes.some(part => u.pathname.includes(part) || fullPath.includes(part));
    const hitRegex = regex && (regex.test(u.pathname) || regex.test(fullPath));
    return !!(hitInclude || hitRegex);
  }

  function tryParseJson(rawText, allowJsonp) {
    const trimmed = rawText.trim();
    if (!trimmed) return undefined;
    const first = trimmed[0];
    if (first === '{' || first === '[') {
      try { return JSON.parse(trimmed); } catch { return undefined; }
    }
    if (!allowJsonp) return undefined;
    const match = trimmed.match(/^[$\w.]+\s*\(([\s\S]+)\)\s*;?$/);
    if (!match) return undefined;
    try { return JSON.parse(match[1]); } catch { return undefined; }
  }

  function notifyLimit(reason) {
    if (limitNotified || !bc) return;
    limitNotified = true;
    try { bc.postMessage({ kind: 'limit', reason }); } catch { /* ignore */ }
  }

  function deliverEntry(entry) {
    if (!active || !bc || !spec) return;
    if (!matchesSpec(entry.u, entry.method)) return;
    if (entry.text.length > spec.maxBytes) {
      notifyLimit('部分单个接口响应超出体积上限，已跳过');
      return;
    }
    const data = tryParseJson(entry.text, spec.allowJsonp);
    if (data === undefined || data === null || typeof data !== 'object') return;
    if (seq >= spec.maxPackets) {
      notifyLimit('接口旁路监听已达 ' + spec.maxPackets + ' 批响应上限');
      return;
    }
    if (totalBytes + entry.text.length > spec.totalMaxBytes) {
      notifyLimit('接口旁路监听累计体积已达上限');
      return;
    }
    totalBytes += entry.text.length;
    seq++;
    try {
      bc.postMessage({
        kind: 'packet',
        packet: {
          seq,
          at: entry.at,
          startedAt: entry.startedAt,
          durationMs: Math.max(0, entry.at - entry.startedAt),
          method: entry.method,
          status: entry.status,
          url: entry.u.origin + entry.u.pathname,
          pathname: entry.u.pathname,
          operation: entry.operation,
          query: sanitizeQuery(entry.u),
          data
        }
      });
    } catch { /* ignore */ }
  }

  function recordRaw(u, method, status, text, startedAt, operation) {
    if (!active || typeof text !== 'string' || !text.length) return;
    const entry = { u, method, status, text, startedAt, at: Date.now(), operation };
    if (activated) {
      deliverEntry(entry);
    } else if (earlyQueue.length < 150 && text.length <= 3 * 1024 * 1024) {
      earlyQueue.push(entry);
    }
  }

  function isJsonLikeHeader(ct) {
    if (!ct) return true;
    return ct.includes('json') || ct.includes('javascript') || ct.includes('text/plain');
  }

  function wrappedFetch(...args) {
    if (!active) return Reflect.apply(origFetch, this, args);
    const startedAt = Date.now();
    let rawUrl = '', method = 'GET', operation = '';
    try {
      const input = args[0], init = args[1];
      rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
      method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
      if (method === 'POST' && typeof init?.body === 'string') operation = extractOperationName(init.body);
    } catch { /* ignore */ }

    const u = precheckUrl(rawUrl);
    const promise = Reflect.apply(origFetch, this, args);
    if (!u || (activated && !matchesSpec(u, method))) return promise;

    promise.then(res => {
      try {
        if (!active || !res || res.status < 200 || res.status >= 300) return;
        const ct = String(res.headers ? Reflect.apply(getHeader, res.headers, ['content-type']) || '' : '').toLowerCase();
        if (!isJsonLikeHeader(ct)) return;
        const cloned = Reflect.apply(cloneResponse, res, []);
        Reflect.apply(readResponseText, cloned, []).then(
          text => recordRaw(u, method, res.status, text, startedAt, operation),
          () => {}
        );
      } catch { /* ignore */ }
    }, () => {});
    return promise;
  }

  function wrappedOpen(method, url, ...rest) {
    if (active) {
      try { xhrMeta.set(this, { method: String(method || 'GET').toUpperCase(), url: String(url ?? '') }); }
      catch { /* ignore */ }
    }
    return Reflect.apply(origOpen, this, [method, url, ...rest]);
  }

  function wrappedSend(...args) {
    const info = active ? xhrMeta.get(this) : null;
    const u = info ? precheckUrl(info.url) : null;
    if (u && (!activated || matchesSpec(u, info.method))) {
      const startedAt = Date.now();
      const operation = info.method === 'POST' && typeof args[0] === 'string' ? extractOperationName(args[0]) : '';
      this.addEventListener('load', () => {
        try {
          if (!active || this.status < 200 || this.status >= 300) return;
          const rt = this.responseType;
          if (rt === 'json' && this.response && typeof this.response === 'object') {
            recordRaw(u, info.method, this.status, JSON.stringify(this.response), startedAt, operation);
          } else if (rt === '' || rt === 'text') {
            const ct = String(this.getResponseHeader('content-type') || '').toLowerCase();
            if (!isJsonLikeHeader(ct)) return;
            recordRaw(u, info.method, this.status, this.responseText, startedAt, operation);
          }
        } catch { /* ignore */ }
      }, { once: true });
    }
    return Reflect.apply(origSend, this, args);
  }

  function uninstall() {
    if (!active) return;
    active = false;
    earlyQueue.length = 0;
    clearTimeout(unclaimedTimer);
    clearTimeout(maxRunTimer);
    if (window.fetch === wrappedFetch) window.fetch = origFetch;
    if (XHRProto.open === wrappedOpen) XHRProto.open = origOpen;
    if (XHRProto.send === wrappedSend) XHRProto.send = origSend;
    try { handoff.close(); } catch { /* ignore */ }
    try {
      if (bc) {
        bc.postMessage({ kind: 'uninstalled', count: seq });
        bc.close();
      }
    } catch { /* ignore */ }
  }

  const unclaimedTimer = setTimeout(() => { if (!activated) uninstall(); }, 25000);
  let maxRunTimer = null;

  handoff.onmessage = event => {
    const msg = event?.data;
    if (activated || !active || msg?.kind !== 'activate' || !msg.channelName || !msg.spec) return;
    activated = true;
    clearTimeout(unclaimedTimer);
    try { handoff.close(); } catch { /* ignore */ }
    spec = msg.spec;
    regex = spec.pattern ? new RegExp(spec.pattern, 'i') : null;
    allowedMethods = new Set(spec.methods || ['GET', 'POST']);
    bc = new BroadcastChannel(msg.channelName);
    bc.onmessage = ev => { if (ev?.data?.kind === 'uninstall') uninstall(); };
    maxRunTimer = setTimeout(uninstall, 15 * 60 * 1000);
    try { bc.postMessage({ kind: 'early-claimed', buffered: earlyQueue.length }); } catch { /* ignore */ }
    for (const item of earlyQueue.splice(0)) deliverEntry(item);
  };

  if (typeof origFetch === 'function') {
    Object.defineProperty(wrappedFetch, 'name', { value: 'fetch', configurable: true });
    window.fetch = wrappedFetch;
  }
  XHRProto.open = wrappedOpen;
  XHRProto.send = wrappedSend;
})();
