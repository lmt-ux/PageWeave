import { siteScope } from '../services/scope.js';

const $=id=>document.getElementById(id);
export function archiveInfo(s) {
  const current=s.documents.find(d=>d.id===s.pageId) || s.documents.at(-1);
  const host=new URL(s.origin).host;
  const label=s.name || current?.title || host;
  const when=new Date(s.createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const active=s.segments?.at(-1);
  const tag=s.windowId?'录制中':active && !active.endedAt?'已暂停':'';
  return { id:s.id, label, host, when, tag };
}

const taskKey=id=>'pageweave-task:'+id;
export function readTask(id) { return id ? localStorage.getItem(taskKey(id)) || '' : ''; }
export function saveTask(id,value) {
  if (!id) return;
  if (!value) localStorage.removeItem(taskKey(id));
  else localStorage.setItem(taskKey(id),value);
}

export function setupWebpages({command,load,state,toast}) {
  const dialog=$('createDialog'), form=$('createForm'), url=$('createUrl'), mode=$('createMode');
  $('task').oninput=()=>saveTask(state.session?.id,$('task').value);
  function describe() {
    const open=mode.value==='open';
    $('urlField').hidden=!open;
    url.required=open;
    $('createNote').textContent=open ?
      '在新标签页打开网址，授权后获取独立快照。现有网页和录制保持不变。' :
      '给当前标签页另建档案，原档案保留。新页面不会继承旧录制、网络清单或 AI 需求。';
    $('createError').hidden=true;
  }
  $('newWebpage').onclick=()=>{
    form.reset();
    mode.value='current';
    describe();
    dialog.showModal();
    $('createName').focus();
  };
  $('captureCurrent').onclick=async()=>{
    const btn=$('captureCurrent');
    btn.disabled=true;
    try {
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      if (!tab?.id) throw new Error('请先切换到目标网页');
      if (tab.url && /^https?:/i.test(tab.url)) {
        const [probe]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>true}).catch(()=>[]);
        if (!probe?.result) {
          await chrome.permissions.request({origins:[siteScope(new URL(tab.url).origin).exact]}).catch(()=>false);
        }
      }
      const result=await command('newWebpage',null,tab.id,{name:'',address:''});
      if (!result?.opening && !result?.running) throw new Error(result?.reason || '网页还没有就绪');
      if (result.id) await load(result.id,true);
      toast('已采集当前网页结构。如需抓取动作或请求，可开启手动录制或 F12 面板。');
    } catch (error) {
      toast(error.message);
    } finally { btn.disabled=false; }
  };
  mode.onchange=()=>{describe();if(mode.value==='open')url.focus();};
  $('cancelCreate').onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    if ($('confirmCreate').disabled) return;
    $('confirmCreate').disabled=true;
    try {
      let address='',tabId;
      if (mode.value==='open') {
        let value=url.value.trim();
        if (!/^https?:\/\//i.test(value) && !value.includes('://')) value='https://'+value;
        let parsed;
        try { parsed=new URL(value); } catch {throw new Error('网址格式不正确');}
        if (!['http:','https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('请输入普通 HTTP 或 HTTPS 网址');
        const granted=await chrome.permissions.request({origins:[parsed.protocol+'//'+parsed.hostname+'/*']});
        if (!granted) throw new Error('未授权该站点。也可以手动打开网页后点击扩展图标。');
        address=parsed.href;
      } else {
        const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
        tabId=tab?.id;
        if (!tabId) throw new Error('请先切换到目标网页');
        if (tab.url && /^https?:/i.test(tab.url)) {
          const [probe]=await chrome.scripting.executeScript({target:{tabId},func:()=>true}).catch(()=>[]);
          if (!probe?.result) {
            await chrome.permissions.request({origins:[siteScope(new URL(tab.url).origin).exact]}).catch(()=>false);
          }
        }
      }
      const result=await command('newWebpage',null,tabId,{name:$('createName').value,address});
      if (!result?.opening && !result?.running) throw new Error(result?.reason || '网页还没有就绪');
      dialog.close();
      if (result.id) await load(result.id,true);
      toast(result.opening?'新网页正在加载，完成后将独立建档。':'已新建独立网页，操作录制未开启。');
    } catch (error) {
      $('createError').hidden=false;
      $('createError').textContent=error.message;
    } finally { $('confirmCreate').disabled=false; }
  };
}
