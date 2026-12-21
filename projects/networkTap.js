// Universal passive read-only Fetch / XMLHttpRequest response observer for MAIN world.
// Works across all websites (virtual lists, signed APIs, GraphQL, REST pagination).
// Never alters outgoing requests, headers, signatures, or response streams,
// and cleanly restores native globals when the plugin run finishes or stops.

export function normalizeTapSpec(tap, runOptions = {}) {
  if (!tap) return null;
  const tapObj = tap === true ? { all: true } : tap;
  const rawIncludes = Array.isArray(tapObj) ? tapObj :
    typeof tapObj === 'string' ? [tapObj] :
    Array.isArray(tapObj.urlIncludes) ? tapObj.urlIncludes :
    typeof tapObj.urlIncludes === 'string' ? [tapObj.urlIncludes] : [];
  const keyword = typeof runOptions?.urlKeyword === 'string' ? runOptions.urlKeyword.trim() : '';
  const includes = [...rawIncludes, ...(keyword ? [keyword] : [])]
    .map(s => String(s || '').trim())
    .filter(Boolean)
    .slice(0, 20);
  const pattern = typeof tapObj?.urlPattern === 'string' && tapObj.urlPattern.trim() ?
    tapObj.urlPattern.trim().slice(0, 400) : null;
  const all = !!tapObj?.all && !includes.length && !pattern;
  if (!all && !includes.length && !pattern) return null;
  if (pattern) {
    new RegExp(pattern, 'i');
  }
  const methods = Array.isArray(tapObj?.methods) && tapObj.methods.length ?
    tapObj.methods.map(m => String(m).toUpperCase()) : ['GET', 'POST'];
  return {
    all,
    includes,
    pattern,
    methods,
    allowJsonp: tapObj?.allowJsonp !== false,
    maxPackets: Math.max(1, Math.min(Number(tapObj?.maxPackets) || 400, 1000)),
    maxBytes: Math.max(4096, Math.min(Number(tapObj?.maxBytes) || 2 * 1024 * 1024, 8 * 1024 * 1024)),
    totalMaxBytes: Math.max(65536, Math.min(Number(tapObj?.totalMaxBytes) || 20 * 1024 * 1024, 48 * 1024 * 1024))
  };
}

// Self-contained function serialized into world: 'MAIN'. Do not reference outer scope.
export function installMainWorldTap(channelName, spec) {
  if (typeof BroadcastChannel !== 'function') return { installed: false };
  // Deduplicate if re-installed on the same channel within the same document.
  try {
    const prior = new BroadcastChannel(channelName);
    prior.postMessage({ kind: 'replace-hook' });
    prior.close();
  } catch { /* ignore */ }
  const bc = new BroadcastChannel(channelName);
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
  const regex = spec.pattern ? new RegExp(spec.pattern, 'i') : null;
  const allowedMethods = new Set(spec.methods || ['GET', 'POST']);

  let active = true;
  let seq = 0;
  let totalBytes = 0;
  let limitNotified = false;

  function parseCandidateUrl(raw) {
    if (!raw) return null;
    try {
      const u = new URL(String(raw), location.href);
      if (!/^https?:$/.test(u.protocol)) return null;
      if (sensitivePath.test(u.pathname) || staticAsset.test(u.pathname)) return null;
      const fullPath = u.origin + u.pathname;
      if (spec.all) {
        if (telemetryNoise.test(fullPath)) return null;
        return u;
      }
      const hitInclude = spec.includes?.length &&
        spec.includes.some(part => u.pathname.includes(part) || fullPath.includes(part));
      const hitRegex = regex && (regex.test(u.pathname) || regex.test(fullPath));
      if (!hitInclude && !hitRegex) return null;
      return u;
    } catch {
      return null;
    }
  }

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

  function notifyLimit(reason) {
    if (limitNotified) return;
    limitNotified = true;
    try { bc.postMessage({ kind: 'limit', reason }); } catch { /* channel closed */ }
  }

  function tryParseJson(rawText) {
    const trimmed = rawText.trim();
    if (!trimmed) return undefined;
    const first = trimmed[0];
    if (first === '{' || first === '[') {
      try { return JSON.parse(trimmed); } catch { return undefined; }
    }
    if (!spec.allowJsonp) return undefined;
    const match = trimmed.match(/^[$\w.]+\s*\(([\s\S]+)\)\s*;?$/);
    if (!match) return undefined;
    try { return JSON.parse(match[1]); } catch { return undefined; }
  }

  function emitPayload(u, method, status, data, byteLen, operation = '', startedAt = Date.now()) {
    if (!active || data === undefined || data === null || typeof data !== 'object') return;
    if (seq >= spec.maxPackets) {
      notifyLimit('接口旁路监听已达 ' + spec.maxPackets + ' 批响应上限');
      return;
    }
    if (totalBytes + byteLen > spec.totalMaxBytes) {
      notifyLimit('接口旁路监听累计体积已达上限');
      return;
    }
    totalBytes += byteLen;
    seq++;
    const now = Date.now();
    try {
      bc.postMessage({
        kind: 'packet',
        packet: {
          seq,
          at: now,
          startedAt,
          durationMs: Math.max(0, now - startedAt),
          method,
          status,
          url: u.origin + u.pathname,
          pathname: u.pathname,
          operation,
          query: spec.recording ? Object.fromEntries(Object.keys(sanitizeQuery(u)).map(k=>[k,true])) : sanitizeQuery(u),
          data
        }
      });
    } catch { /* Non-cloneable or channel closed */ }
  }

  // Recorder diagnostics carry only a path and the omission reason, never the body.
  function omitted(u, method, status, startedAt, reason) {
    if (!spec.recording || !active || seq >= spec.maxPackets) return;
    try {
      bc.postMessage({kind:'packet',packet:{
        seq:++seq, url:u.origin + u.pathname, method, status, startedAt,
        durationMs:Math.max(0,Date.now()-startedAt), omitted:reason
      }});
    } catch { /* The recorder may have stopped. */ }
  }

  function emitText(u, method, status, text, operation = '', startedAt = Date.now()) {
    if (!active || typeof text !== 'string') return;
    if (text.length > spec.maxBytes) {
      if (spec.recording) return omitted(u, method, status, startedAt, 'large');
      notifyLimit('部分单个接口响应超出体积上限，已跳过');
      return;
    }
    const parsed = tryParseJson(text);
    if (parsed !== undefined) emitPayload(u, method, status, parsed, text.length, operation, startedAt);
    else omitted(u, method, status, startedAt, text.trim() ? 'invalid' : 'empty');
  }

  function isJsonLikeHeader(ct) {
    if (!ct) return true;
    return ct.includes('json') || ct.includes('javascript') || ct.includes('text/plain');
  }

  function wrappedFetch(...args) {
    if (!active) return Reflect.apply(origFetch, this, args);
    const startedAt = Date.now();
    let rawUrl = '';
    let method = 'GET';
    let operation = '';
    try {
      const input = args[0];
      const init = args[1];
      rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url || '';
      method = String(init?.method || (typeof input === 'object' && input?.method) || 'GET').toUpperCase();
      if (method === 'POST' && typeof init?.body === 'string') {
        operation = extractOperationName(init.body);
      }
    } catch { /* Keep native fetch behavior untouched. */ }

    const matchedUrl = allowedMethods.has(method) ? parseCandidateUrl(rawUrl) : null;
    const promise = Reflect.apply(origFetch, this, args);
    if (!matchedUrl) return promise;

    promise.then(res => {
      try {
        if (!active || !res || res.status < 200 || res.status >= 300) return;
        const ct = String(res.headers ? Reflect.apply(getHeader, res.headers, ['content-type']) || '' : '').toLowerCase();
        if (!isJsonLikeHeader(ct)) return;
        const cl = Number(res.headers ? Reflect.apply(getHeader, res.headers, ['content-length']) || 0 : 0);
        if (cl > spec.maxBytes) return omitted(matchedUrl, method, res.status, startedAt, 'large');
        const cloned = Reflect.apply(cloneResponse, res, []);
        Reflect.apply(readResponseText, cloned, []).then(
          text => emitText(matchedUrl, method, res.status, text, operation, startedAt),
          () => omitted(matchedUrl, method, res.status, startedAt, 'unavailable')
        );
      } catch { /* Never disturb page response consumption. */ }
    }, () => {});

    return promise;
  }

  function wrappedOpen(method, url, ...rest) {
    if (active) {
      try {
        xhrMeta.set(this, {
          method: String(method || 'GET').toUpperCase(),
          url: String(url ?? '')
        });
      } catch { /* ignore */ }
    }
    return Reflect.apply(origOpen, this, [method, url, ...rest]);
  }

  function wrappedSend(...args) {
    const info = active ? xhrMeta.get(this) : null;
    const matchedUrl = info && allowedMethods.has(info.method) ? parseCandidateUrl(info.url) : null;
    if (matchedUrl) {
      const startedAt = Date.now();
      const operation = info.method === 'POST' && typeof args[0] === 'string' ? extractOperationName(args[0]) : '';
      this.addEventListener('load', () => {
        try {
          if (!active || this.status < 200 || this.status >= 300) return;
          const rt = this.responseType;
          if (rt === 'json') {
            if (this.response && typeof this.response === 'object') {
              const approx = JSON.stringify(this.response).length;
              if (approx <= spec.maxBytes) emitPayload(matchedUrl, info.method, this.status, this.response, approx, operation, startedAt);
              else omitted(matchedUrl, info.method, this.status, startedAt, 'large');
            }
          } else if (rt === '' || rt === 'text') {
            const ct = String(this.getResponseHeader('content-type') || '').toLowerCase();
            if (!isJsonLikeHeader(ct)) return;
            emitText(matchedUrl, info.method, this.status, this.responseText, operation, startedAt);
          }
        } catch { /* Ignore binary or unreadable XHR states. */ }
      }, { once: true });
    }
    return Reflect.apply(origSend, this, args);
  }

  function uninstall() {
    if (!active) return;
    active = false;
    clearTimeout(safetyTimer);
    if (window.fetch === wrappedFetch) window.fetch = origFetch;
    if (XHRProto.open === wrappedOpen) XHRProto.open = origOpen;
    if (XHRProto.send === wrappedSend) XHRProto.send = origSend;
    try {
      bc.postMessage({ kind: 'uninstalled', count: seq });
      bc.close();
    } catch { /* already closed */ }
  }

  const safetyTimer = setTimeout(uninstall, 15 * 60 * 1000);
  bc.onmessage = event => {
    const kind = event?.data?.kind;
    if (kind === 'uninstall' || kind === 'replace-hook') uninstall();
  };

  if (typeof origFetch === 'function') {
    Object.defineProperty(wrappedFetch, 'name', { value: 'fetch', configurable: true });
    window.fetch = wrappedFetch;
  }
  XHRProto.open = wrappedOpen;
  XHRProto.send = wrappedSend;
  return { installed: true };
}
