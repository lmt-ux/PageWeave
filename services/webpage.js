const pendingKey=id=>'newWebpage:'+id;
const storage=chrome.storage.session;
export function pageName(name) {
  return String(name||'').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,64);
}

export async function openWebpage(address,name) {
  const url=new URL(address);
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入普通 HTTP 或 HTTPS 网址');
  const tab=await chrome.tabs.create({url:url.href,active:true});
  // The controller serializes tab updates behind this command. Never retain the query.
  await storage.set({[pendingKey(tab.id)]:{origin:url.origin,name:pageName(name),at:Date.now()}});
  return {opening:true,tabId:tab.id};
}
export function forgetWebpage(tabId) { return storage.remove(pendingKey(tabId)); }
export async function acceptWebpage(service,tab) {
  const name=pendingKey(tab.id);
  const pending=(await storage.get(name))[name];
  if (!pending) return false;
  if (tab.status!=='complete') return true;
  await forgetWebpage(tab.id);
  if (Date.now()-pending.at>120000 || !tab.url || new URL(tab.url).origin!==pending.origin) {
    await service.notify(null,!!tab.active,'新网页已跳转或无法访问，请在目标页面点击 PageWeave 图标建档。');
    return true;
  }
  if (!await service.current(tab.id)) {
    await service.start(tab,{separate:true,name:pending.name,background:!tab.active});
  }
  return true;
}

// Only a document that received the original isolated-world marker can continue.
// The URL comparison stays inside the tab, without saving raw query parameters.
export async function sameWebpage(session,tabId) {
  if (session.scope!=='single') return true;
  try {
    const [result]=await chrome.scripting.executeScript({
      target:{tabId}, args:[session.id],
      func:id=>{
        const app=globalThis.PageWeave;
        return app?.binding?.id===id && app.binding.path===app.dom.webpagePath();
      }
    });
    return !!result?.result;
  } catch { return false; }
}
