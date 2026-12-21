// Invoked only by the local DevTools panel after the user clicks the GET button.
// The page's isolated world lets the browser supply its normal same-origin headers.
export async function requestResource({ tabId, url, accept, filename }) {
  if (!Number.isInteger(tabId) || typeof url !== 'string' || url.length > 8192) throw new Error('请求地址无效');
  const target = new URL(url);
  if (!/^https?:$/.test(target.protocol) || target.username || target.password ||
      [...target.searchParams.keys()].some(k => /token|signature|auth|credential|secret|session|key|password/i.test(k))) {
    throw new Error('带敏感参数的地址仅支持读取原响应');
  }
  if (typeof accept !== 'string' || !/^[\x20-\x7e]{1,320}$/.test(accept)) accept = '*/*';
  let results;
  try {
    results = await chrome.scripting.executeScript({
      target:{tabId}, world:'ISOLATED', args:[target.href,accept,String(filename).slice(0,120)],
      func:async (href, accept, filename) => {
        const origin = new URL(href).origin;
        if (origin !== location.origin) return { error:'只允许在原页面发起同源 GET，跨域资源请下载原响应' };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(),20000);
        const limit = 32 * 1024 * 1024;
        try {
          const response = await fetch(href,{ method:'GET',mode:'same-origin',credentials:'same-origin',
            redirect:'error',cache:'no-cache',headers:{Accept:accept},signal:controller.signal });
          if (!response.ok) return { error:'浏览器返回 HTTP ' + response.status };
          if (Number(response.headers.get('content-length')) > limit) return {error:'重新获取上限为 32 MB'};
          const reader = response.body?.getReader();
          if (!reader) return {error:'响应没有可下载的内容'};
          const parts = [];
          let bytes = 0;
          while (true) {
            const { done,value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > limit) { await reader.cancel(); return {error:'资源超过 32 MB'}; }
            parts.push(value);
          }
          if (origin !== location.origin) return {error:'页面已切换'};
          const blob = new Blob(parts,{type:'application/octet-stream'});
          const link = document.createElement('a');
          const local = URL.createObjectURL(blob);
          link.href = local;
          link.download = filename;
          link.click();
          setTimeout(() => URL.revokeObjectURL(local),60000);
          return { bytes,status:response.status };
        } catch (error) {
          return { error:error.name === 'AbortError' ? '重新获取超时' : '请求未完成，可能发生重定向或受到页面限制' };
        } finally { clearTimeout(timer); controller.abort(); }
      }
    });
  } catch { throw new Error('无法访问当前页，请在原标签点击一次 PageWeave 扩展图标后再试'); }
  if (!results?.[0]?.result) throw new Error('页面已切换或请求被取消');
  if (results[0].result.error) throw new Error(results[0].result.error);
  return results[0].result;
}
