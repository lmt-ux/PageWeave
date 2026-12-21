import { download } from '../exporters/download.js';
import { size } from '../services/network.js';

export function resourceName(row) {
  const suffix = {
    'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/avif':'avif',
    'text/css':'css','text/plain':'txt','application/json':'json','audio/mpeg':'mp3','audio/ogg':'ogg',
    'video/mp4':'mp4','video/webm':'webm','font/woff':'woff','font/woff2':'woff2','application/wasm':'wasm',
    'text/html':'html.txt','image/svg+xml':'svg.txt','text/javascript':'js.txt','application/javascript':'js.txt'
  }[row.mime] || 'bin';
  const name = row.path.split('/').at(-1).replace(/\.[a-z0-9]{1,8}$/i,'').replace(/[^\p{L}\p{N}_-]/gu,'_').slice(0,65);
  return 'PW-' + row.id + '-' + (name || 'resource') + '.' + suffix;
}

export function readOriginal(item) {
  return new Promise((resolve,reject) => {
    if (item.row.decodedBytes > 33554432) return reject(new Error('资源大于 32 MB，请在浏览器网络面板中查看'));
    let expired = false;
    const timer = setTimeout(() => { expired = true; reject(new Error('读取超时，请重新加载资源')); },12000);
    try {
      item.entry.getContent((data,encoding) => {
        clearTimeout(timer);
        if (expired) return;
        try {
          if (chrome.runtime.lastError || typeof data !== 'string' || (!data && item.row.decodedBytes !== 0)) {
            throw new Error('浏览器未保留响应内容，请开着监听刷新页面');
          }
          if (data.length > 45000000) throw new Error('响应内容过大');
          let content = data;
          if (encoding === 'base64') {
            const raw = atob(data);
            content = new Uint8Array(raw.length);
            for (let i=0;i<raw.length;i++) content[i] = raw.charCodeAt(i);
          }
          const blob = new Blob([content],{type:'application/octet-stream'});
          if (blob.size > 33554432) throw new Error('响应超过 32 MB');
          resolve(blob);
        } catch (error) { reject(error); }
      });
    } catch { clearTimeout(timer); reject(new Error('原响应已失效')); }
  });
}

export async function resourceAction(item, action) {
  const { row,entry } = item;
  const filename = resourceName(row);
  if (action === 'fetch') {
    if (row.method !== 'GET' || row.category === 'socket') throw new Error('仅支持 GET 资源');
    const accept = row.requestHeaders.find(([name]) => name === 'accept')?.[1] || '*/*';
    const response = await chrome.runtime.sendMessage({ type:'resourceGET',
      tabId:chrome.devtools.inspectedWindow.tabId,url:entry.request.url,accept,filename });
    if (!response?.ok) throw new Error(response?.error || '未能读取资源');
    return 'HTTP ' + response.data.status + ' · 已请求下载 ' + size(response.data.bytes);
  }
  const blob = await readOriginal(item);
  if (action === 'download') {
    download(filename,blob);
    return '已请求下载原响应 · ' + size(blob.size);
  }
  if (!blob.size) return '响应为空';
  if (!/^text\/|json|javascript|xml|svg|urlencoded|graphql/i.test(row.mime)) {
    return '二进制内容 · ' + size(blob.size) + '，可下载原响应查看。';
  }
  const text = await blob.slice(0,32768).text();
  if (blob.size <= 32768 && row.mime.includes('json')) {
    try { return JSON.stringify(JSON.parse(text),null,2).slice(0,65536); } catch { /* keep original text */ }
  }
  return text + (blob.size > 32768 ? '\n…仅预览前 32 KB' : '');
}
