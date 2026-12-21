import asyncio
import json
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent.parent


def serve_extension_route(route):
    u = urlparse(route.request.url)
    if u.hostname != 'pw-ext.local':
        return None
    rel = u.path.lstrip('/')
    if rel == '__harness__.html':
        return route.fulfill(
            status=200,
            content_type='text/html; charset=utf-8',
            body='<!doctype html><meta charset="utf-8"><title>PageWeave Test Harness</title><body></body>'
        )
    target = (ROOT / rel).resolve()
    if target.is_file() and target.is_relative_to(ROOT):
        ctype = {'.js':'text/javascript', '.html':'text/html', '.css':'text/css'}.get(target.suffix, 'text/plain') + '; charset=utf-8'
        return route.fulfill(status=200, path=target, content_type=ctype)
    return route.abort()


async def test_network_tap_virtual_list(browser):
    """Test 1: Universal networkTap on inner virtual scroll container + native restore + secret strip."""
    context = await browser.new_context()
    page = await context.new_page()
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))

    async def handle_route(route):
        u = urlparse(route.request.url)
        if u.hostname == 'mock-saas.local':
            if u.path == '/orders':
                html = """<!doctype html><meta charset="utf-8"><title>SaaS Orders</title>
                <style>
                  html, body { margin: 0; height: 100vh; overflow: hidden; }
                  #scroller { height: 220px; overflow-y: auto; }
                  .row { height: 90px; border-bottom: 1px solid #ddd; }
                </style>
                <body>
                  <div id="scroller"><div id="list"></div></div>
                  <script>
                    let pageNo = 0;
                    const list = document.getElementById('list');
                    const scroller = document.getElementById('scroller');
                    async function loadPage(p) {
                      const res = await fetch('/api/orders?page=' + p + '&token=SECRET_SHOULD_STRIP');
                      const json = await res.json();
                      // Virtual list behavior: replace previous DOM items!
                      list.innerHTML = '';
                      for (const item of json.data.records) {
                        const div = document.createElement('div');
                        div.className = 'row';
                        div.textContent = item.orderNo + ' ' + item.title;
                        list.append(div);
                      }
                    }
                    scroller.addEventListener('scroll', () => {
                      if (pageNo < 2 && scroller.scrollTop > 40) {
                        pageNo = 2;
                        loadPage(2);
                      }
                    });
                    window.__loadInitial = () => { pageNo = 1; return loadPage(1); };
                  </script>
                </body>"""
                return await route.fulfill(status=200, content_type='text/html; charset=utf-8', body=html)
            if u.path == '/api/orders':
                p = '2' if 'page=2' in u.query else '1'
                records = (
                    [{'id': 'o1', 'orderNo': 'ORD-101', 'title': 'Alpha'}, {'id': 'o2', 'orderNo': 'ORD-102', 'title': 'Beta'}, {'id': 'o3', 'orderNo': 'ORD-103', 'title': 'Gamma'}]
                    if p == '1' else
                    [{'id': 'o4', 'orderNo': 'ORD-201', 'title': 'Delta'}, {'id': 'o5', 'orderNo': 'ORD-202', 'title': 'Epsilon'}]
                )
                return await route.fulfill(
                    status=200,
                    content_type='application/json; charset=utf-8',
                    body=json.dumps({'code': 0, 'data': {'records': records, 'page': int(p)}})
                )
        return await route.abort()

    await page.route('**/*', handle_route)
    await page.goto('https://mock-saas.local/orders')

    # Save native references before tap
    await page.evaluate('() => { window.__origFetch = window.fetch; window.__origOpen = XMLHttpRequest.prototype.open; }')

    # Load collectors + pageRuntime
    for rel in ['collectors/privacy.js', 'collectors/dom.js', 'projects/pageRuntime.js']:
        await page.add_script_tag(content=(ROOT / rel).read_text(encoding='utf-8'))

    # Extract installMainWorldTap from projects/networkTap.js and run it
    tap_src = (ROOT / 'projects' / 'networkTap.js').read_text(encoding='utf-8')
    await page.evaluate("""async ([tapSrc]) => {
      const modUrl = URL.createObjectURL(new Blob([tapSrc], { type: 'text/javascript' }));
      const mod = await import(modUrl);
      URL.revokeObjectURL(modUrl);
      const spec = mod.normalizeTapSpec({ all: true });
      window.PageWeave.automation.begin('run-1', {}, { tapChannel: 'pw-test-tap-1' });
      mod.installMainWorldTap('pw-test-tap-1', spec);
    }""", [tap_src])

    # Trigger page 1 load, then scroll inner container via automation.scrollStep() to trigger page 2
    await page.evaluate('() => window.__loadInitial()')
    await page.wait_for_timeout(120)
    await page.evaluate('() => window.PageWeave.automation.scrollStep()')
    await page.wait_for_timeout(200)

    # Read packets, stop runtime, verify native fetch/XHR restored
    res = await page.evaluate("""async () => {
      const pkts = window.PageWeave.automation.tapped();
      await window.PageWeave.automation.end('run-1');
      await new Promise(r => setTimeout(r, 80));
      return {
        packetCount: pkts.length,
        items: pkts.flatMap(p => p.data?.data?.records || []).map(r => r.orderNo),
        hasSecret: JSON.stringify(pkts).includes('SECRET_SHOULD_STRIP'),
        domCount: document.querySelectorAll('.row').length,
        fetchRestored: window.fetch === window.__origFetch,
        xhrRestored: XMLHttpRequest.prototype.open === window.__origOpen
      };
    }""")

    assert not errors, f'Page errors: {errors}'
    assert res['packetCount'] == 2, f"Expected 2 packets, got {res['packetCount']}"
    assert res['items'] == ['ORD-101', 'ORD-102', 'ORD-103', 'ORD-201', 'ORD-202'], res['items']
    assert not res['hasSecret'], 'Secret query param leaked into tap packet!'
    assert res['domCount'] == 2, f"Virtual list should only have 2 DOM rows, got {res['domCount']}"
    assert res['fetchRestored'] and res['xhrRestored'], 'Native fetch/XHR not restored after stop!'
    await context.close()
    print('OK: Test 1 (Universal networkTap + virtual list + secret strip + native restore)')


async def test_early_tap_reload_first(browser):
    """Test 2: document_start earlyTapMain.js captures Page 1 before page scripts run."""
    context = await browser.new_context()
    page = await context.new_page()

    early_src = (ROOT / 'projects' / 'earlyTapMain.js').read_text(encoding='utf-8')
    await page.add_init_script(early_src)

    async def handle_route(route):
        u = urlparse(route.request.url)
        if u.hostname == 'mock-early.local':
            if u.path == '/':
                html = """<!doctype html><meta charset="utf-8"><title>Early Tap</title>
                <body><script>
                  window.__p1Done = fetch('/api/feed?page=1').then(r => r.json());
                </script></body>"""
                return await route.fulfill(status=200, content_type='text/html; charset=utf-8', body=html)
            if u.path == '/api/feed':
                return await route.fulfill(
                    status=200,
                    content_type='application/json; charset=utf-8',
                    body=json.dumps({'items': [{'id': 1, 'name': 'FirstScreenItem'}]})
                )
        return await route.abort()

    await page.route('**/*', handle_route)
    await page.goto('https://mock-early.local/')
    await page.evaluate('() => window.__p1Done')

    for rel in ['collectors/privacy.js', 'collectors/dom.js', 'projects/pageRuntime.js']:
        await page.add_script_tag(content=(ROOT / rel).read_text(encoding='utf-8'))

    tap_src = (ROOT / 'projects' / 'networkTap.js').read_text(encoding='utf-8')
    packets = await page.evaluate("""async ([tapSrc]) => {
      const modUrl = URL.createObjectURL(new Blob([tapSrc], { type: 'text/javascript' }));
      const mod = await import(modUrl);
      URL.revokeObjectURL(modUrl);
      const spec = mod.normalizeTapSpec({ all: true });
      window.PageWeave.automation.begin('run-early', {}, { tapChannel: 'pw-early-chan' });
      const handoff = new BroadcastChannel('__pw_early_handoff__');
      handoff.postMessage({ kind: 'activate', channelName: 'pw-early-chan', spec });
      handoff.close();
      await new Promise(r => setTimeout(r, 120));
      const pkts = window.PageWeave.automation.tapped();
      await window.PageWeave.automation.end('run-early');
      return pkts;
    }""", [tap_src])

    assert len(packets) == 1, f'Expected 1 early Page-1 packet, got {len(packets)}'
    assert packets[0]['data']['items'][0]['name'] == 'FirstScreenItem'
    await context.close()
    print('OK: Test 2 (reloadFirst / earlyTapMain.js document_start Page-1 capture)')


async def test_pause_resume_stop_checkpoint(browser):
    """Test 3: Pause / Resume / Stop lifecycle via PageWeave.automation.checkpoint()."""
    context = await browser.new_context()
    page = await context.new_page()
    await page.set_content('<!doctype html><meta charset="utf-8"><body></body>')
    for rel in ['collectors/privacy.js', 'collectors/dom.js', 'projects/pageRuntime.js']:
        await page.add_script_tag(content=(ROOT / rel).read_text(encoding='utf-8'))

    result = await page.evaluate("""async () => {
      const run = window.PageWeave.automation;
      run.begin('run-ctrl');
      let ticks = 0;
      const loop = (async () => {
        while (await run.checkpoint()) {
          ticks++;
          await run.sleep(25);
        }
      })();
      await new Promise(r => setTimeout(r, 70));
      run.pause('run-ctrl');
      await new Promise(r => setTimeout(r, 40));
      const atPause = ticks;
      await new Promise(r => setTimeout(r, 90));
      const stillPaused = ticks;
      run.resume('run-ctrl');
      await new Promise(r => setTimeout(r, 80));
      const afterResume = ticks;
      run.stop('run-ctrl');
      await loop;
      return { atPause, stillPaused, afterResume, stopped: run.stopped() };
    }""")

    assert result['atPause'] >= 1, result
    assert result['stillPaused'] == result['atPause'], f'Loop did not pause: {result}'
    assert result['afterResume'] > result['stillPaused'], f'Loop did not resume: {result}'
    assert result['stopped'] is True
    await context.close()
    print('OK: Test 3 (Pause / Resume / Stop checkpoint lifecycle)')


async def test_response_sampler_and_tasks_store_and_custom_projects(browser):
    """Tests 4, 5, 6: F12-free sampleBody, customProjects CRUD, and tasks/store.js IndexedDB dedup."""
    context = await browser.new_context()
    page = await context.new_page()
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))

    async def handle_route(route):
        res = serve_extension_route(route)
        if res is not None:
            return await res
        return await route.abort()

    await page.route('**/*', handle_route)
    await page.goto('https://pw-ext.local/__harness__.html')

    # Mock minimal chrome.storage.local for customProjects.js
    await page.evaluate("""() => {
      const mem = {};
      window.chrome = {
        runtime: { getURL: p => 'https://pw-ext.local/' + p },
        storage: {
          local: {
            async get(k) { return { [k]: mem[k] }; },
            async set(obj) { Object.assign(mem, obj); }
          }
        }
      };
    }""")

    # Test 4: services/response.js sampleBody privacy & structure
    sample_res = await page.evaluate("""async () => {
      const { sampleBody } = await import('/services/response.js');
      const payload = JSON.stringify({
        code: 0,
        password: 'super-secret-password',
        token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdef1234567890',
        contact: 'user@example.com',
        items: [{ title: 'Order A', count: 42 }]
      });
      return sampleBody(payload, 'application/json');
    }""")
    assert sample_res['state'] == 'sample', sample_res
    paths = [f['path'] for f in sample_res['fields']]
    assert '$.code' in paths and '$.items[0].title' in paths and '$.items[0].count' in paths, paths
    assert not any('password' in p or 'token' in p or 'contact' in p for p in paths), paths
    assert sample_res['omitted'] >= 3, sample_res
    print('OK: Test 4 (F12-free services/response.js sampleBody redaction & structure)')

    # Test 5: projects/customProjects.js declarative JSON import + add + remove
    custom_res = await page.evaluate("""async () => {
      const mod = await import('/projects/customProjects.js');
      const spec = mod.parseDeclarativePluginJson(JSON.stringify({
        name: '测试订单采集',
        host: 'orders.example.com',
        pathname: '/api/orders',
        driveMode: 'scroll',
        selectedColumns: ['orderNo', 'title']
      }));
      const added = await mod.addCustomProjectSpec(spec);
      const countAfterAdd = mod.getAllProjects().filter(p => p.id === added.id).length;
      await mod.removeCustomProjectSpec(added.id);
      const countAfterRemove = mod.getAllProjects().filter(p => p.id === added.id).length;
      return { id: added.id, countAfterAdd, countAfterRemove };
    }""")
    assert custom_res['countAfterAdd'] == 1 and custom_res['countAfterRemove'] == 0, custom_res
    print('OK: Test 5 (projects/customProjects.js JSON import / add / permanent delete)')

    # Test 6: tasks/store.js IndexedDB createJob -> saveChunk dedup -> records -> removeJob
    store_res = await page.evaluate("""async () => {
      const store = await import('/tasks/store.js');
      const job = await store.createJob({
        project: { id: 'xhs-comments', name: '小红书帖子评论' },
        name: '回归测试任务',
        source: 'https://www.xiaohongshu.com/explore',
        options: { notes: 5 },
        keywords: ['咖啡', '手冲'],
        context: '/explore|'
      });
      const lease = 'lease-test-1';
      await store.updateJob(job.id, j => { j.lease = lease; j.status = 'running'; });
      const j1 = await store.saveChunk(job.id, lease, {
        complete: 'note-1',
        posts: [{ '帖子ID': 'note-1', '帖子标题': '手冲咖啡指南' }],
        rows: [
          { '帖子ID': 'note-1', '评论ID': 'c1', '层级': '主评论', '作者': 'Alice', '正文': '好喝', '发布时间': '今天' },
          { '帖子ID': 'note-1', '评论ID': 'c1', '层级': '主评论', '作者': 'Alice', '正文': '好喝', '发布时间': '今天' },
          { '帖子ID': 'note-1', '评论ID': 'c2', '层级': '主评论', '作者': 'Bob', '正文': '收藏了', '发布时间': '今天' }
        ]
      });
      const rows = await store.records(job.id, 0);
      const posts = await store.jobPosts(job.id, 0, rows);
      await store.removeJob(job.id);
      const afterDelete = await store.getJob(job.id);
      return {
        added: j1.added,
        duplicates: j1.duplicates,
        total: j1.total,
        completed: j1.completed,
        rowCount: rows.length,
        postCount: posts.length,
        afterDelete
      };
    }""")
    assert store_res['added'] == 2, store_res
    assert store_res['duplicates'] == 1, store_res
    assert store_res['total'] == 2 and store_res['rowCount'] == 2, store_res
    assert store_res['postCount'] == 1, store_res
    assert store_res['completed'] == ['note-1'], store_res
    assert store_res['afterDelete'] is None, store_res
    assert not errors, f'Page errors: {errors}'
    await context.close()
    print('OK: Test 6 (tasks/store.js IndexedDB job lifecycle & cross-chunk deduplication)')


async def test_panel_archives(browser):
    context = await browser.new_context(viewport={'width': 340, 'height': 720})
    page = await context.new_page()
    page.set_default_timeout(3500)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    await page.route('**/*', serve_extension_route)
    await page.goto('https://pw-ext.local/__harness__.html')
    await page.evaluate("""async () => {
      sessionStorage.setItem('pageweave-workbench-mode', 'capture');
      const {ArchiveRepository} = await import('/repositories/archive.js');
      const repo = new ArchiveRepository();
      for (const id of ['a','b','c']) {
        const origin = id === 'c' ? 'https://other.test' : 'https://demo.test';
        const name = id + ' 示例'.repeat(25);
        const doc = {id, title:name, capturedAt:1};
        await repo.save({id, origin, name, running:true, documents:[doc], pageId:id,
          createdAt:1, updatedAt:1, scope:'single', segments:[], tracks:{}, eventCount:0});
        await repo.transaction(['pages'], 'readwrite', ({pages}) => pages.put({
          ...doc, sessionId:id, url:origin, headings:[], dom:{count:1,text:'示例'}, assets:{entries:[]}, viewport:{},
          groups:[], limits:[], links:[], images:[], queryKeys:[]
        }));
      }
    }""")
    await page.add_init_script("""{
      const event = {addListener(){}};
      const storage = {get:async()=>({}), set:async()=>{}};
      window.calls = [];
      window.chrome = {
        tabs:{query:async()=>[{id:1,url:'https://demo.test'}], onActivated:event, onUpdated:event},
        storage:{session:storage, local:storage, onChanged:event},
        permissions:{request:async()=>!!window.granted, contains:async()=>false},
        runtime:{getURL:p=>location.origin+'/'+p, onMessage:event, sendMessage:async msg=>{
          calls.push(msg);
          if (msg.type === 'remove') {
            if (msg.id === 'b' && !window.retry) return {ok:false,error:'模拟失败'};
            const {ArchiveRepository} = await import('/repositories/archive.js');
            await new ArchiveRepository().remove(msg.id);
          }
          return {ok:true};
        }}
      };
    }""")
    await page.goto('https://pw-ext.local/panel/index.html')
    await page.wait_for_function("document.querySelector('#archiveCount').textContent === '3'")
    await page.click('#sessions')
    await page.click('#archiveRows button')
    await page.wait_for_selector('#begin:enabled')
    assert await page.is_checked('#scope')
    assert await page.locator('#jumpLocal,.local-ai,#beginAcross').count() == 0
    assert await page.locator('.exportBox #exportScope').count() == 1
    async with page.expect_download() as downloaded:
        await page.click('#archive')
    from zipfile import ZipFile
    with ZipFile(await (await downloaded.value).path()) as bundle:
        assert 'ai/index.json' in bundle.namelist()
    await page.click('#begin')
    await page.wait_for_function("document.querySelector('#toast').textContent.includes('未授予权限')")
    await page.evaluate("window.granted = true")
    await page.click('#begin')
    await page.uncheck('#scope')
    await page.click('#begin')
    assert await page.evaluate("calls.filter(x=>x.type==='begin').map(x=>x.scope)") == ['host','single']
    await page.click('#sessions')
    await page.check('#selectArchives')
    await page.fill('#archiveSearch', 'demo.test')
    assert await page.is_disabled('#delete')
    await page.check('#selectArchives')
    assert await page.locator('#archiveRows input:checked').count() == 2
    assert await page.evaluate("document.querySelector('#archives').scrollWidth <= document.querySelector('#archives').clientWidth")
    await page.click('#delete')
    await page.click('#confirm [value=cancel]')
    assert not await page.evaluate("calls.some(x=>x.type==='remove')")
    await page.click('#delete')
    await page.click('#confirm [value=remove]')
    await page.wait_for_function("document.querySelector('#archiveStatus').textContent.includes('失败 1')")
    assert await page.locator('#archiveRows input:checked').count() == 1
    await page.evaluate('window.retry = true')
    await page.click('#delete')
    await page.click('#confirm [value=remove]')
    await page.wait_for_function("document.querySelector('#archiveCount').textContent === '1'")
    await page.fill('#archiveSearch', '')
    assert 'other.test' in await page.inner_text('#archiveRows')
    assert await page.evaluate("calls.filter(x=>x.type==='remove').map(x=>x.id)") == ['a','b','b']
    await page.click('#closeArchives')
    await page.click('#openProjects')
    await page.locator('#projectCards .pw-project-card').filter(has_text='BOSS 直聘 · 搜索与打招呼').get_by_text('配置与查看').click()
    assert await page.locator('#pw-opt-query').is_visible()
    assert await page.locator('#pw-opt-rounds').input_value() == '5'
    assert await page.locator('#pw-opt-pages').input_value() == '1'
    await page.evaluate("""async () => {
      const {showResult} = await import('/projects/results.js');
      const {bossJobs} = await import('/projects/plugins/bossJobs.js');
      const items = Array.from({length:24}, (_,i)=>({
        id:String(i), title:(i === 23 ? '测试' : '前端开发')+'工程师 '+i, company:'示例科技',
        salary:'12-18K', area:'示例城市 · 高新区', tags:'1-3年 · 本科', page:1, round:0,
        description:'职责示例 '+i, skills:'排版 · 设计', detailPath:'.job-detail-body',
        status:i===22?'已发送':'预览', link:'https://example.org/job/'+i, path:'li:nth-child('+(i+1)+')'
      }));
      showResult(bossJobs,bossJobs.extract({items,notices:[],scanned:24,matched:24,pages:1,scrolls:0}));
    }""")
    assert await page.locator('#projectResultCards article').count() == 20
    await page.set_viewport_size({'width':820,'height':830})
    await page.locator('#projectResultCards .pw-result-title').nth(1).click()
    assert '职责示例 1' in await page.inner_text('.pw-result-preview')
    await page.set_viewport_size({'width':340,'height':720})
    assert not await page.locator('.pw-result-preview').is_visible()
    await page.locator('#projectResultCards .pw-result-title').first.click()
    assert '职责示例 0' in await page.inner_text('#projectFields')
    await page.click('#closeProjectDetails')
    await page.click('#projectNext')
    assert await page.locator('#projectResultCards article').count() == 4
    await page.click('#projectLayout')
    assert await page.locator('#projectBody tr').count() == 4
    assert await page.locator('#projectHead th[data-key="职位ID"]').count() == 1
    await page.click('#projectLayout')
    await page.fill('#projectSearch', '前端')
    await page.select_option('#projectFilter', '预览')
    assert '22 条' in await page.inner_text('#projectRange')
    await page.fill('#projectSearch', '没有匹配结果')
    assert await page.is_disabled('#exportCsv') and await page.is_disabled('#exportJson')
    await page.fill('#projectSearch', '前端')
    await page.locator('#projectResultCards .pw-detail-btn').first.click()
    assert 'li:nth-child(1)' in await page.inner_text('#projectFields')
    await page.click('#closeProjectDetails')
    await page.click('#toggleColumns')
    await page.click('#selectCoreCols')
    import csv
    import io
    exports = {}
    for ext in ['Csv', 'Json']:
        async with page.expect_download() as download:
            await page.click('#export' + ext)
        exports[ext] = Path(await (await download.value).path()).read_text(encoding='utf-8-sig')
    rows = list(csv.DictReader(io.StringIO(exports['Csv'])))
    assert rows == json.loads(exports['Json']) and len(rows) == 22
    assert rows[0]['职位描述'] == '职责示例 0' and rows[0]['技能要求'] == '排版 · 设计'
    assert all(row['状态'] == '预览' and '前端' in row['职位'] and '卡片Path' not in row for row in rows)
    assert not errors, errors
    await context.close()
    print('OK: Test 7 (archive selection, cancellation, retry, recording scope)')


async def test_boss_greet(browser):
    """All routes terminate locally. No live site or actual messaging."""
    context = await browser.new_context(service_workers='block')
    page = await context.new_page()
    url = 'https://www.zhipin.com/web/geek/jobs'

    async def fixture(route):
        if route.request.url == url:
            return await route.fulfill(content_type='text/html; charset=utf-8', body='<body></body>')
        for rel in ['projects/plugins/bossJobs.js', 'exporters/download.js']:
            if route.request.url == 'https://www.zhipin.com/' + rel:
                return await route.fulfill(path=ROOT / rel, content_type='text/javascript')
        await route.abort()

    await context.route('**/*', fixture)
    await page.goto(url)
    for rel in ['collectors/privacy.js', 'collectors/dom.js', 'projects/pageRuntime.js']:
        await page.add_script_tag(content=(ROOT / rel).read_text(encoding='utf-8'))
    await page.evaluate("""async () => {
      const {bossJobs:p} = await import('/projects/plugins/bossJobs.js');
      const {csv} = await import('/exporters/download.js');
      const saved = {};
      window.sent = [];
      window.chrome = {storage:{local:{
        get:async keys => Object.fromEntries([].concat(keys).map(k=>[k,saved[k]])),
        set:async values => Object.assign(saved,values),
        remove:async key => delete saved[key]
      }}};
      const run = PageWeave.automation;
      window.testGreet = async (args={}) => {
        const {mode='send',include='',exclude='',scenario='',accept=true} = args;
        window.confirm = msg => { window.promptText = msg; return accept; };
        const jobs = [['a','开发','甲'],['a','开发','甲'],['b','开发','乙'],['c','销售','丙'],
                      ['d','设计','丁'],['e','运营','戊'],['f','工程','己']];
        document.body.innerHTML = '<div class="job-list-container"><ul class="rec-job-list"></ul></div>' +
          '<div class="job-detail-container"><div class="job-detail-box"></div></div>';
        const box = document.querySelector('.job-detail-box');
        for (const [id,title,company] of jobs) {
          const card = document.createElement('div');
          card.className = 'job-card-wrap';
          card.innerHTML = '<li class="job-card-box"><div class="job-info"><a class="job-name" href="/job_detail/' +
            id + '.html?tracking=discard">' + title + '</a><span class="job-salary">8K</span></div>' +
            '<span class="boss-name">' + company + '</span><span class="company-location">城市</span></li>';
          document.querySelector('ul').append(card);
          card.onclick = () => {
            document.querySelector('.active')?.classList.remove('active');
            card.classList.add('active');
            box.innerHTML = '<div class="job-detail-header"><div class="job-detail-info"><span class="job-name">' +
              title + '</span></div><div class="job-detail-op"><a class="op-btn-chat">' +
              (scenario==='known'?'继续沟通':'立即沟通') + '</a></div></div><a class="more-job-btn" href="/job_detail/' +
              (scenario==='wrong'?'other':id) + '.html">详情</a>';
            if (scenario==='stop') run.stop();
            if (scenario==='blocked') box.insertAdjacentHTML('beforeend','<div role="alert">请先登录</div>');
            if (scenario==='switch') history.pushState({},'',location.pathname+'?changed');
            box.querySelector('.op-btn-chat').onclick = () => {
              sent.push(id);
              if (scenario==='uncertain') return run.stop();
              const popup = document.createElement('div');
              popup.className = 'zp-start-chat-greet-dialog';
              popup.innerHTML = '<div class="zp-start-chat-greet-header"><h3>已向对方发送消息</h3></div>' +
                '<div class="zp-start-chat-greet-footer"><a class="zp-start-chat-greet-btn">留在此页</a></div>';
              popup.querySelector('a').onclick = () => popup.remove();
              document.body.append(popup);
            };
          };
        }
        if (args.query) {
          document.body.insertAdjacentHTML('afterbegin','<div class="job-search-form"><div class="search-input-box">' +
            '<div class="input-wrap"><input type="text"></div><a class="search-btn">搜索</a></div></div>');
          const list = document.querySelector('ul');
          const template = list.firstChild.cloneNode(true);
          function append(i) {
            const card = template.cloneNode(true);
            card.querySelector('a').href = '/job_detail/demo-' + i + '.html';
            card.querySelector('a').textContent = '前端开发 ' + i;
            card.querySelector('.job-info').insertAdjacentHTML('beforeend','<ul class="tag-list"><li>本科</li><li>经验不限</li></ul>');
            list.append(card);
          }
          document.querySelector('.search-btn').onclick = () => {
            if (document.querySelector('input').value !== '前端') return;
            history.pushState({}, '', '?query=test');
            list.replaceChildren();
            append(1);
            list.style.cssText = 'height:72px;overflow:auto';
            list.firstChild.style.height = '180px';
            list.addEventListener('scroll', () => append(2), {once:true});
          };
          const next = document.createElement('button');
          next.textContent = '下一页';
          next.onclick = () => {
            list.replaceChildren();
            append(2);
            append(3);
            next.disabled = true;
          };
          list.after(next);
        }
        run.begin('test');
        const result = p.extract(await p.collect(p.prepareOptions({
          mode, include, exclude, limit:'3', details:args.details ?? '0', rounds:args.rounds ?? '0', pages:args.pages, query:args.query
        })));
        await run.end('test');
        history.replaceState({},'',location.pathname);
        return {...result, sent:[...sent], csv:csv(result.rows), promptText:window.promptText};
      };
    }""")

    async def execute(**kwargs):
        return await page.evaluate('args => testGreet(args)', kwargs)

    full = await execute(mode='preview')
    assert len(full['rows']) == 6 and not full['sent']
    combined = await execute(mode='preview', query='前端', rounds='1', pages='3')
    assert [r['职位ID'] for r in combined['rows']] == ['demo-1','demo-2','demo-3'], combined
    assert combined['rows'][2]['采集页序'] == '2' and combined['rows'][1]['累计滚动'] == '1'
    assert combined['rows'][0]['职位标签'] == '本科 · 经验不限' and not combined['sent']
    stale = await execute(mode='preview', query='未提交')
    assert not stale['rows'] and '未能核实' in stale['notices'][0]
    preview = await execute(mode='preview', include='开发，销售', exclude='销售')
    assert not preview['sent'] and len(preview['rows']) == 2
    assert all(r['状态'] == '预览' and r['卡片Path'] for r in preview['rows'])
    assert not (await execute(include='开发', accept=False))['sent']
    for case in ['wrong', 'blocked', 'stop', 'switch']:
        result = await execute(include='开发', scenario=case)
        assert not result['sent'] and result['notices'], result
    result = await execute(include='开发')
    assert result['sent'] == ['a', 'b'], result
    assert all(r['状态'] == '已发送' and r['沟通Path'] for r in result['rows'])
    assert '销售' not in result['promptText'] and 'tracking' not in result['csv']
    assert len(result['csv'].splitlines()) - 1 == len(result['rows']) == 2
    again = await execute(include='开发')
    assert again['sent'] == ['a','b'] and all(r['状态']=='已发送过' for r in again['rows'])
    known = await execute(include='设计', scenario='known')
    assert known['rows'][0]['状态'] == '已沟通过' and known['sent'] == ['a','b']
    assert (await execute(include='设计'))['sent'] == ['a','b']
    pending = await execute(include='运营', scenario='uncertain')
    assert pending['rows'][0]['状态'] == '待核实'
    assert (await execute(include='运营'))['sent'] == ['a','b','e']
    await context.close()
    print('OK: Test 8 (BOSS preview, confirmation, ID checks, cancellation, deduplication and export)')


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch()
        try:
            await test_network_tap_virtual_list(browser)
            await test_early_tap_reload_first(browser)
            await test_pause_resume_stop_checkpoint(browser)
            await test_response_sampler_and_tasks_store_and_custom_projects(browser)
            await test_panel_archives(browser)
            await test_boss_greet(browser)
        finally:
            await browser.close()
    print('ALL E2E REGRESSION TESTS PASSED')


if __name__ == '__main__':
    asyncio.run(main())
