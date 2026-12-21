"""Offline MV3 recording regression. Disposable profile with all web requests served by local fixtures."""
import json
import shutil
import time
import tempfile
from zipfile import ZipFile
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SITE = 'https://fixture.test/'


BOSS = 'https://www.zhipin.com/'


def boss_fixture(route):
    # No external connections. The native form must replace the original document.
    url = route.request.url
    if url == BOSS + 'chengshi/c123456789/':
        return route.fulfill(content_type='text/html; charset=utf-8', body="""<!doctype html>
          <div class="search-box"><div class="search-form">
            <form class="search-form-shadow" action="/web/geek/jobs">
              <div class="search-form-con"><p class="ipt-wrap"><input name="term" type="text"></p></div>
              <button class="btn btn-search">搜索</button>
            </form>
          </div></div>""")
    if url != BOSS + 'web/geek/jobs?term=Design':
        return route.abort()
    return route.fulfill(content_type='text/html; charset=utf-8', body="""<!doctype html>
      <div class="job-search-form"><div class="search-input-box"><div class="input-wrap">
        <input value="Design"></div></div></div>
      <div class="job-list-container"><ul class="rec-job-list"></ul></div>
      <div class="job-detail-container"><div class="job-detail-box"></div></div>
      <script>
        window.sent=[];
        const list=document.querySelector('ul');
        for(const id of ['one','two','three']){
          const card=document.createElement('div');
          card.className='job-card-wrap';
          card.innerHTML='<li class="job-card-box"><div class="job-info"><a class="job-name" href="/job_detail/'+id+'.html">Design '+id+'</a>' +
            '<span class="job-salary">10-15K</span><ul class="tag-list"><li>本科</li></ul></div>' +
            '<span class="boss-name">示例公司 '+id+'</span><span class="company-location">示例城市</span></li>';
          list.append(card);
          card.onclick=()=>{
            list.querySelector('.active')?.classList.remove('active');
            card.classList.add('active');
            const detail=document.querySelector('.job-detail-box');
            setTimeout(()=>{
              detail.innerHTML='<div class="job-detail-header"><div class="job-detail-info"><span class="job-name">Design '+id+'</span></div>'+
                '<div class="job-detail-op"><a class="op-btn-chat">'+(id==='two'?'继续沟通':'立即沟通')+'</a></div></div>'+
                '<div class="job-detail-body"><ul class="job-label-list"><li>排版</li></ul><p class="desc">设计示例 '+id+'</p>'+
                '<a class="more-job-btn" href="/job_detail/'+id+'.html">原页</a></div>';
              detail.querySelector('.op-btn-chat').onclick=()=>{
                window.sent.push(id);
                const popup=document.createElement('div');
                popup.className='zp-start-chat-greet-dialog';
                popup.innerHTML='<div class="zp-start-chat-greet-header"><h3>已向对方发送消息</h3></div>'+
                  '<div class="zp-start-chat-greet-footer"><a class="zp-start-chat-greet-btn">留在此页</a>'+
                  '<a class="zp-start-chat-greet-btn zp-start-chat-greet-btn-primary">继续沟通</a></div>';
                popup.querySelector('a').onclick=()=>popup.remove();
                document.body.append(popup);
              };
            },80);
          };
        }
      </script>""")


def test_home_search(page, panel):
    def run(query, mode):
        return panel.evaluate("""async opts=>{
          const {executeProject}=await import('/projects/runner.js');
          const {bossJobs}=await import('/projects/plugins/bossJobs.js');
          try {
            return await executeProject(bossJobs,{...opts,rounds:'0',details:'3',limit:'3'});
          } catch (e) {return {failure:e.message};}
        }""",dict(query=query,mode=mode))
    page.goto(BOSS + 'chengshi/c123456789/')
    assert '填写' in run('', 'preview')['failure']
    page.evaluate("""() => {
      const form = document.querySelector('form');
      form.action = 'https://outside.test/';
    }""")
    assert '目标不在当前站点' in run('Design', 'preview')['failure']
    page.evaluate("""() => {
      const form = document.querySelector('form');
      form.action = '/web/geek/jobs';
      form.target = '_blank';
      form.className = 'alternate';
      form.after(form.cloneNode(true));
    }""")
    assert '多组' in run('Design', 'preview')['failure']
    page.evaluate("""() => {
      const [form, copy] = document.forms;
      copy.style.opacity = '0';
      form.hidden = true;
      setTimeout(() => { form.hidden = false; }, 700);
    }""")
    result = run('Design', 'preview')
    assert 'failure' not in result and len(result['rows']) == 3, result
    assert not page.evaluate('window.sent') and result['rows'][1]['状态']=='已沟通过'
    assert result['rows'][2]['职位描述']=='设计示例 three' and result['rows'][0]['技能要求']=='排版'
    page.goto(BOSS + 'chengshi/c123456789/')
    page.evaluate("""() => {
      const form = document.querySelector('form');
      form.setAttribute('action','javascript:void(0);');
      form.onsubmit = event => {
        event.preventDefault();
        location.href = '/web/geek/jobs?term=' + form.querySelector('input').value;
      };
    }""")
    result = run('Design', 'preview')
    assert len(result.get('rows', [])) == 3, result
    # The same verified search can be reused without another form submission.
    dialogs = []
    def confirm(dialog):
        dialogs.append(dialog.message)
        dialog.accept()
    page.on('dialog',confirm)
    result = run('Design','send')
    assert len(dialogs)==1 and 'Design two' not in dialogs[0], result
    assert page.evaluate('window.sent') == ['one','three'], result
    assert [r['状态'] for r in result['rows']]==['已发送','已沟通过','已发送']
    assert not page.locator('.zp-start-chat-greet-dialog').count()
    print('OK: MV3 native home search, real document change, detail binding and simulated greeting')


def fixture(route):
    if route.request.url.startswith(BOSS):
        return boss_fixture(route)
    url = route.request.url
    if not url.startswith(SITE):
        return route.abort()
    if url == SITE:
        return route.fulfill(content_type='text/html; charset=utf-8', body="""<!doctype html>
          <button id="go">Load</button><div id="result"></div><a class="search"><span>Search</span></a>
          <input placeholder="Query" value="private-input"><input type="password" value="hidden-secret">
          <ul id="list"><li>Sample alpha</li><li>Sample beta</li></ul>
          <script>
          go.onclick=async()=>{
            const res=await fetch('/data.json');
            result.textContent=(await res.json()).title;
          };
          </script>""")
    if url.endswith('/late.json'):
        time.sleep(0.35)
    if url.endswith('/invalid.json'):
        return route.fulfill(content_type='application/json',body='{invalid')
    if url.endswith('/large.json'):
        return route.fulfill(json={'huge':'x'*140000})
    return route.fulfill(json={'title':'Public record', 'password':'never-store', 'items':[{'label':'Item 1'}]})


def main():
    with tempfile.TemporaryDirectory() as temp, sync_playwright() as pw:
        ext = Path(temp) / 'extension'
        for name in ['app','collectors','controllers','exporters','icons','network','panel','projects','repositories','services','tasks','vendor']:
            shutil.copytree(ROOT / name, ext / name)
        manifest = json.loads((ROOT / 'manifest.json').read_text(encoding='utf8'))
        manifest['permissions'].append('webNavigation')
        manifest['optional_permissions'].remove('webNavigation')
        manifest['host_permissions'] = [SITE+'*', BOSS+'*']
        (ext / 'manifest.json').write_text(json.dumps(manifest),encoding='utf8')
        browser = pw.chromium.launch_persistent_context(str(Path(temp)/'profile'), headless=False,
            args=['--headless=new', '--host-resolver-rules=MAP * ~NOTFOUND', f'--disable-extensions-except={ext}', f'--load-extension={ext}'])
        try:
            browser.set_default_timeout(6000)
            browser.route('https://**/*', fixture)
            worker = browser.service_workers[0] if browser.service_workers else browser.wait_for_event('serviceworker')
            panel = browser.new_page()
            panel.goto(worker.url.split('/app/')[0]+'/panel/index.html')
            page = browser.new_page()
            page.goto(SITE)
            tab = panel.evaluate('async()=> (await chrome.tabs.query({active:true,currentWindow:true}))[0].id')
            def command(kind, **kw):
                reply = panel.evaluate('msg=>chrome.runtime.sendMessage(msg)', dict(type=kind,tabId=tab,**kw))
                assert reply['ok'], reply
                return reply.get('data')
            def until(predicate, arg=None):
                deadline = time.monotonic()+6
                while time.monotonic() < deadline:
                    if panel.evaluate(predicate, arg):
                        return
                    page.wait_for_timeout(80)
                raise AssertionError(predicate)
            sid = command('newWebpage')['id']
            panel.evaluate("""async id=>{
              const {ArchiveRepository} = await import('/repositories/archive.js');
              window.repo = new ArchiveRepository();
              window.session = ()=>repo.get(id);
              window.recorded = async()=> {
                const s = await session();
                const {stream} = await repo.traceData(s.pageId);
                return stream.filter(g=>g.type==='trace').flatMap(g=>g.rows);
              };
            }""",sid)
            command('begin',id=sid,scope='host',autoSamples=False)
            until("async()=> (await session()).documents.length === 2")
            page.evaluate("fetch('/before.json')")
            assert not command('samples',id=sid,enabled=True)['failed']
            page.click('#go')
            page.wait_for_selector('text=Public record')
            until("async()=> (await recorded()).length === 1")
            first = panel.evaluate('async()=> (await recorded())[0]')
            assert first['source'] == 'recorder' and first['response']['state'] == 'sample', first
            assert first['path'] == SITE+'data.json' and 'never-store' not in json.dumps(first)
            page.evaluate("""async()=> {
              await fetch('/large.json');
              await fetch('/invalid.json').then(r=>r.text());
              const xhr = new XMLHttpRequest();
              xhr.open('GET','/list.json');
              xhr.responseType = 'json';
              xhr.send();
            }""")
            until("async()=> (await recorded()).length >= 4")
            responses = panel.evaluate('async()=> (await recorded()).map(r=>r.response.state)')
            assert sorted(responses) == ['invalid','large','sample','sample'], responses
            command('samples',id=sid,enabled=False)
            page.evaluate("fetch('/disabled.json')")
            page.evaluate("document.querySelector('li').textContent='Transient item'")
            page.wait_for_timeout(460)
            page.evaluate("document.querySelector('li').textContent='Final item'")
            page.click('.search span')
            command('samples',id=sid,enabled=True)
            command('refresh',id=sid)
            page.evaluate("document.querySelector('li').textContent='Before navigation'")
            page.wait_for_timeout(400)
            page.evaluate("document.querySelector('li').textContent='Last version'")
            old_page = panel.evaluate('async()=> (await session()).pageId')
            page.evaluate("""async()=> {
              const p = fetch('/late.json');
              await new Promise(r=>setTimeout(r,10));
              history.pushState({},'', '/details');
              await p;
            }""")
            until("async old=> (await session()).pageId !== old",arg=old_page)
            until("async old=> (await repo.traceData(old)).stream.some(g=>g.rows?.some(r=>r.path.endsWith('/late.json')))",arg=old_page)
            page.evaluate("fetch('/new.json')")
            until("async()=> (await recorded()).length >= 1")
            command('pause',id=sid)
            old = panel.evaluate("""async id=>{
              const {buildTrace}=await import('/services/trace.js');
              const s=await session(), page=await repo.page(id), doc=s.documents.find(d=>d.id===id);
              const {events,stream}=await repo.traceData(id);
              const trace=buildTrace(s,doc,page,events,stream);
              return {rows:page.collectedRows, controls:page.controls, actions:trace.actions,
                states:trace.stats, paths:trace.requests.filter(r=>r.source==='recorder').map(r=>r.path)};
            }""",old_page)
            assert len(old['paths']) == 5 and old['states']['sampled'] == 3, old['paths']
            assert 'Transient item' in json.dumps(old['rows']), old['rows']
            assert 'Before navigation' in json.dumps(old['rows']), old['rows']
            assert any(c['tag']=='a' and c['label']=='Search' for c in old['controls'])
            assert not any(secret in json.dumps(old) for secret in ['private-input','hidden-secret','never-store'])
            assert any(a['label']=='Load' and a['requestIds'] for a in old['actions'])
            assert any(a['label']=='Search' and a['selector'].endswith('a:nth-of-type(1)') for a in old['actions']), old['actions']
            assert len(panel.evaluate("recorded()")) == 1
            with panel.expect_download() as saved:
                panel.evaluate("""async id=>{
                  const {exportSelection}=await import('/exporters/selection.js');
                  await exportSelection(repo,await session(),{selectedPage:id,wholeSegment:true,
                    include:['structure','actions','lists','linksTrace']});
                }""",old_page)
            with ZipFile(saved.value.path()) as archive:
                payload = b'\n'.join(archive.read(name) for name in archive.namelist())
                assert b'Transient item' in payload and b'Public record' in payload
                assert not any(text in payload for text in [b'private-input',b'hidden-secret',b'never-store',b'rawJson'])
                traces = [json.loads(archive.read(f)) for f in archive.namelist() if f.endswith('/trace/index.json')]
                assert [t['stats']['sampled'] for t in traces] == [3,1], traces
            command('continue',id=sid,autoSamples=True)
            page.evaluate("fetch('/after-resume.json')")
            until("async()=> (await recorded()).some(r=>r.path.endsWith('/after-resume.json'))")
            command('end',id=sid)
            page.evaluate("fetch('/after-stop.json')")
            page.wait_for_timeout(300)
            assert len(panel.evaluate("recorded()")) == 1
            print('OK: real MV3 recording, live sampling, Fetch/XHR, route attribution, recycled rows, privacy and stop')
            test_home_search(page, panel)
        finally:
            browser.close()


if __name__ == '__main__':
    main()
