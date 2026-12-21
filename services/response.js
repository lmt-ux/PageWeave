import '../collectors/privacy.js';

const { redact } = globalThis.PageWeave.privacy;

const excluded = new RegExp([
  'password|passwd|token|secret|authorization|cookie|authenticat|session|credential|signature',
  'api.?key|private.?key|bearer|csrf|xsrf|jwt',
  '(^|[._/-])(auth|login|otp|pin|sign|key|verify|refresh|oauth|passwords?|codes?|cert|sso)([._/-]|$)',
  'phone|mobile|email|address|real.?name|identity|id.?card|passport|credit.?card|bank',
  '支付|令牌|密码|密钥|手机|验证码|身份证|地址|邮箱'
].join('|'), 'i');

const sensitivePath = new RegExp(
  '(?:^|/)(?:auth|login|logout|oauth\\w*|token|tokens|sessions?|password|verify|credential\\w*|sso|payment|billing|account|wallet|profile|private)(?:[./_-]|$)',
  'i'
);

const sensitiveValue = new RegExp([
  '(?:bearer|basic)\\s+\\S+',
  '-----BEGIN ',
  '[\\w.+-]+@[\\w.-]+\\.\\w+',
  '(?:\\d[ -]?){11,}',
  '[a-z0-9+/_=-]{32,}',
  '(?:password|token|secret|authorization|cookie|session|api[_-]?key|csrf)\\s*["\']?\\s*[:=]'
].join('|'), 'i');

export const sampleLimit = 128 * 1024;

export function samplePolicy(row) {
  if (row.category !== 'fetch' || !/json|^text\/plain$/.test(row.mime)) return 'unsupported';
  if (row.decodedBytes > sampleLimit) return 'large';
  if (row.status === 204 || row.decodedBytes === 0) return 'empty';
  if (sensitivePath.test(row.path) || row.queryKeys.some(k => excluded.test(k))) return 'protected';
  return null;
}

function safeString(text) {
  if (sensitiveValue.test(text)) return null;
  return redact(text)
    .replace(/https?:\/\/[^\s"<>]+/gi, value => {
      try {
        const u = new URL(value);
        return u.origin + u.pathname;
      } catch {
        return '[链接]';
      }
    })
    .replace(/[?#][^\s"<>]*=[^\s"<>]*/g, '[参数已省略]')
    .replace(/\s+/gu, ' ')
    .trim();
}

function fieldPath(path, key) {
  return /^[A-Za-z_$][\w$]*$/.test(key)
    ? path + '.' + key
    : path + '[' + JSON.stringify(key) + ']';
}

// Only selected primitive leaves leave the DevTools context. Never persist a raw body.
export function sampleBody(data, mime) {
  if (typeof data !== 'string') return { state: 'unavailable' };
  if (!data.trim()) return { state: 'empty' };
  if (data.length > sampleLimit || new Blob([data]).size > sampleLimit) return { state: 'large' };

  let root;
  let format;
  try {
    root = JSON.parse(data);
    format = 'json';
  } catch {
    if (mime !== 'text/plain' || /^\s*[<{\[]/.test(data)) return { state: 'invalid' };
    root = data;
    format = 'text';
  }

  let truncated = false;
  let omitted = 0;
  let spent = 0;
  let visited = 0;
  const fields = [];

  function visit(value, path, depth) {
    if (++visited > 180 || fields.length >= 48 || spent >= 4800 || path.length > 240 || depth > 7) {
      truncated = true;
      return;
    }

    if (value !== null && typeof value === 'object') {
      if (Array.isArray(value)) {
        for (let i = 0; i < Math.min(value.length, 5); i++) {
          visit(value[i], path + '[' + i + ']', depth + 1);
        }
        if (value.length > 5) truncated = true;
      } else {
        for (const [key, v] of Object.entries(value)) {
          if (visited >= 180 || spent >= 4800 || fields.length >= 48) {
            truncated = true;
            break;
          }
          const isHttpCode = key === 'code' && Number.isInteger(v) && v >= 0 && v <= 599;
          if ((excluded.test(key) && !isHttpCode) || key.length > 70 || safeString(key) !== key || /[?&=]/.test(key)) {
            omitted++;
            continue;
          }
          visit(v, fieldPath(path, key), depth + 1);
        }
      }
      return;
    }

    if (typeof value === 'string') {
      value = safeString(value);
      if (value === null) {
        omitted++;
        return;
      }
      if (value.length > 200) {
        value = value.slice(0, 200) + '…';
        truncated = true;
      }
    }

    if (typeof value === 'number' && Math.abs(value) >= 1e10) {
      omitted++;
      return;
    }

    spent += path.length + String(value).length;
    fields.push({ path, value });
  }

  visit(root, '$', 0);
  const state = fields.length ? 'sample' : omitted ? 'protected' : 'empty';
  return { state, format, fields, truncated, omitted };
}

export function sampleFromEntry(entry, row) {
  const reason = samplePolicy(row);
  if (reason) return Promise.resolve({ state: reason });

  return new Promise(resolve => {
    let done = false;
    const finish = result => {
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ state: 'unavailable' }), 3000);

    try {
      entry.getContent((data, encoding) => {
        if (done) return;
        try {
          if (chrome.runtime.lastError || typeof data !== 'string') {
            return finish({ state: 'unavailable' });
          }
          if (encoding === 'base64') {
            if (data.length > sampleLimit * 1.4) return finish({ state: 'large' });
            const raw = atob(data);
            data = new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
          }
          finish(sampleBody(data, row.mime));
        } catch {
          finish({ state: 'unavailable' });
        }
      });
    } catch {
      finish({ state: 'unavailable' });
    }
  });
}
