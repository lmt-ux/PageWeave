import '../collectors/privacy.js';

const { redact } = globalThis.PageWeave.privacy;
export const categories = {
  all:'全部', fetch:'Fetch/XHR', doc:'文档', css:'CSS', js:'JS', font:'字体', img:'图片',
  media:'媒体', manifest:'清单', socket:'套接字', wasm:'Wasm', other:'其他'
};
const labels = { xhr:'fetch',fetch:'fetch',xmlhttprequest:'fetch',eventsource:'fetch',
  document:'doc',main_frame:'doc',sub_frame:'doc',stylesheet:'css',script:'js',font:'font',
  image:'img',media:'media',manifest:'manifest',websocket:'socket',wasm:'wasm' };
const safeRequest = new Set(['accept','accept-language','accept-encoding','content-type','content-length','cache-control','range','sec-fetch-dest','sec-fetch-mode','sec-fetch-site']);
const safeResponse = new Set(['content-type','content-length','content-encoding','content-range','accept-ranges','cache-control','expires','last-modified','vary','date','age']);
function headers(list, allowed) {
  return (list || []).filter(h => allowed.has(h.name.toLowerCase())).map(h =>
    [h.name.toLowerCase(),redact(String(h.value)).slice(0,320)]);
}
const count = x => typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.round(x) : null;
function category(type, mime, url) {
  const ext = url.pathname.split('.').at(-1).toLowerCase();
  if (/^wss?:$/.test(url.protocol)) return 'socket';
  if (mime === 'application/wasm' || ext === 'wasm') return 'wasm';
  if (mime.includes('manifest') || ext === 'webmanifest') return 'manifest';
  if (labels[type]) return labels[type];
  if (/^image\//.test(mime) || /^(png|gif|avif|jpeg|jpg|svg|ico|webp|bmp)$/.test(ext)) return 'img';
  if (/^(audio|video)\//.test(mime) || /^(mp3|ogg|m4a|webm|mp4|m3u8|m4s|flac|wav)$/.test(ext)) return 'media';
  if (mime.includes('font') || /^(woff2?|eot|otf|ttf)$/.test(ext)) return 'font';
  if (mime.includes('javascript') || /^(js|mjs|cjs)$/.test(ext)) return 'js';
  if (mime.includes('css') || ext === 'css') return 'css';
  if (/html/.test(mime)) return 'doc';
  if (mime.includes('json')) return 'fetch';
  return 'other';
}
export function summarize(entry, id) {
  const req = entry.request, res = entry.response || {};
  let u;
  try { u = new URL(req.url); } catch { return null; }
  if (!/^(https?|wss?):$/.test(u.protocol)) return null;
  const path = redact(u.origin + u.pathname).slice(0,1400);
  const mime = String(res.content?.mimeType || '').toLowerCase().split(';')[0].trim().slice(0,120);
  const type = String(entry._resourceType || '').toLowerCase();
  const timings = {};
  for (const key of ['blocked','dns','connect','ssl','send','wait','receive']) {
    const n = count(entry.timings?.[key]);
    if (n != null) timings[key] = n;
  }
  return {
    id, requestId:crypto.randomUUID(), observedAt:Date.now(), path, method:String(req.method || 'GET').slice(0,16), status:count(res.status) || 0,
    category:category(type,mime,u), mime, initiator:String(entry._initiator?.type || type || '').slice(0,40),
    at:Date.parse(entry.startedDateTime) || Date.now(), ms:count(entry.time),
    bytes:count(res._transferSize) ?? count(res.bodySize) ?? count(res.content?.size),
    decodedBytes:count(res.content?.size), timings, queryKeys:[...new Set(u.searchParams.keys())]
      .filter(k => /^[a-z0-9._-]{1,64}$/i.test(k)).slice(0,40),
    requestHeaders:headers(req.headers,safeRequest), responseHeaders:headers(res.headers,safeResponse)
  };
}
export function size(n) {
  if (n == null) return '—';
  if (n < 1024) return n + ' B';
  return n < 1048576 ? (n/1024).toFixed(1) + ' KB' : (n/1048576).toFixed(2) + ' MB';
}
export function groupNetwork(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.category)) groups.set(row.category,[]);
    groups.get(row.category).push(row);
  }
  return groups;
}
// Never put a HAR handle, raw URL, request payload or response body in storage.
export function networkRecord(row) {
  const {id,requestId,observedAt,path,method,status,category,mime,initiator,at,ms,bytes,decodedBytes,queryKeys,timings} = row;
  return {id,requestId,observedAt,path,method,status,category,mime,initiator,at,ms,bytes,decodedBytes,queryKeys,timings};
}
export function matches(row, filter) {
  if (filter.category !== 'all' && row.category !== filter.category) return false;
  if (filter.method && filter.method !== row.method) return false;
  if (filter.status === 'error' && row.status && row.status < 400) return false;
  if (filter.status && filter.status !== 'error' && Math.floor(row.status/100) !== Number(filter.status)) return false;
  const haystack = [row.method,row.path,row.status,row.mime,row.initiator,...row.queryKeys].join(' ').toLowerCase();
  return !filter.search || haystack.includes(filter.search.toLowerCase());
}
