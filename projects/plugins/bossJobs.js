// The city home page submits a native form. No guessed search URL or API calls.
const site = 'https://www.zhipin.com';
function isHome(value) {
  const url = new URL(value);
  return url.origin === site && /^\/(?:chengshi\/c\d+\/?)?$/.test(url.pathname);
}
function isResults(value) {
  const url = new URL(value);
  return url.origin === site && /^\/web\/geek\/jobs\/?$/.test(url.pathname);
}

// Runs in the original document before the runner binds to the result page.
function submitHome(query) {
  if (!query) return {error:'请先在插件的「站内搜索」中填写职位或公司。'};
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible';
  const blocked = () => document.hidden || [...document.querySelectorAll(
    '.login-dialog,.login-mask,.login-modal,.verify-dialog,.verify-wrap,.security-verify,#captcha'
  )].some(visible);
  if (blocked()) return {error:'请保持首页在前台，并手动处理登录或验证。'};
  // Some home variants mount a search widget without a form, or keep a
  // second, hidden header. Pair the actual controls within the nearest widget.
  const usable = el => visible(el) && !el.matches(':disabled,[aria-disabled="true"]') &&
    !el.closest('[inert],[aria-hidden="true"]') && el.getBoundingClientRect().width > 0 &&
    el.getBoundingClientRect().height > 0 && el.checkVisibility({opacityProperty:true});
  const widget = '.search-form-shadow,.search-form,.search-box,.job-search-form,[role="search"]';
  const candidates = [];
  for (const box of document.querySelectorAll('input')) {
    if (!['text','search'].includes(box.type) || box.readOnly || !usable(box)) continue;
    const root = box.closest(widget) || box.form;
    if (!root || (!box.closest(widget) && !/职位|公司/.test(box.placeholder))) continue;
    for (const submit of root.querySelectorAll('button,.btn-search,[role="button"],input[type="submit"]')) {
      const label = submit.innerText || submit.value || submit.getAttribute('aria-label') || '';
      if (!usable(submit) || !/^搜索(?:职位)?$/.test(label.replace(/\s/g,''))) continue;
      if (submit.form && submit.form !== box.form) continue;
      candidates.push({box, submit});
    }
  }
  if (!candidates.length) return {retry:true, error:'首页未找到可用的职位输入框和搜索按钮，请等页面加载完成，或在职位列表运行。'};
  if (candidates.length > 1) return {error:'首页有多组可用的搜索控件，请在网站搜索后从职位列表运行。'};
  const {box, submit} = candidates[0];
  const form = box.form;
  function safeDestination() {
    const raw = submit.getAttribute('formaction') ?? form?.getAttribute('action') ?? '';
    // A no-op action is common when the site's submit handler owns navigation.
    if (/^javascript:\s*(?:void\s*\(\s*0\s*\))?\s*;?$/i.test(raw.trim())) return true;
    try { return new URL(raw || location.href, document.baseURI).origin === location.origin; }
    catch { return false; }
  }
  if (!safeDestination()) return {error:'首页搜索表单的目标不在当前站点，已停止。'};
  box.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, query);
  box.dispatchEvent(new Event('input', {bubbles:true}));
  box.dispatchEvent(new Event('change', {bubbles:true}));
  if (blocked() || box.value.trim() !== query || !usable(box) || !usable(submit) ||
      box.form !== form || (submit.form && submit.form !== form) || !safeDestination()) {
    return {error:'首页搜索内容发生变化，已停止。'};
  }
  // Keep native form submission in the tab that the user selected.
  const target = submit.getAttribute('formtarget');
  try {
    if (submit.form) submit.setAttribute('formtarget', '_self');
    submit.click();
  } finally {
    if (submit.form && target === null) submit.removeAttribute('formtarget');
    else if (target !== null) submit.setAttribute('formtarget', target);
  }
  return {submitted:true};
}

// Serialized by chrome.scripting. Keep all page-side helpers inside collect.
async function collect(options = {}) {
  const { dom, automation: run } = globalThis.PageWeave;
  const origin = 'https://www.zhipin.com';
  let start = location.href;
  let transitioning = false;
  let verifiedQuery = '';
  let pages = 0;
  let scrolls = 0;
  const searchBox = '.job-search-form .search-input-box';
  // Inputs are excluded from dom.text. Only address the public search field
  // for submitting and checking the supplied query, never for extraction.
  function input() {
    const root = one(document, searchBox);
    const fields = [...(root?.querySelectorAll('.input-wrap input') || [])].filter(el =>
      ['text','search'].includes(el.type) && el.getClientRects().length &&
      getComputedStyle(el).visibility === 'visible' && dom.allowed(el.parentElement));
    return fields.length === 1 ? fields[0] : null;
  }
  const list = '.job-list-container .rec-job-list .job-card-wrap';
  const dialog = '.zp-start-chat-greet-dialog';
  const storage = chrome.storage.local;
  const items = [];
  const notices = [];
  const send = options.mode === 'send';
  const limit = [1, 3, 5].includes(options.limit) ? options.limit : 1;
  let switched = document.hidden;
  let scanned = 0;
  let matched = 0;
  let detailCount = 0;
  const detailLimit = Math.min(45, Math.max(0, Number(options.details) || 0));
  let current;

  function onVisibility() {
    if (document.hidden) switched = true;
  }
  function visible(node) {
    return node?.isConnected && dom.allowed(node) && node.getClientRects().length &&
      getComputedStyle(node).visibility === 'visible';
  }
  function one(root, selector) {
    const nodes = [...root.querySelectorAll(selector)].filter(visible);
    return nodes.length === 1 ? nodes[0] : null;
  }
  function check() {
    if (run.stopped()) throw new Error('已停止。');
    if (switched || document.hidden || (!transitioning && location.href !== start) || location.origin !== origin ||
        !/^\/web\/geek\/jobs\/?$/.test(location.pathname)) throw new Error('页面已切换，请回到原职位列表重新运行。');
    if (!transitioning && verifiedQuery && input()?.value.trim() !== verifiedQuery) {
      throw new Error('网站搜索词已更改，已停止。');
    }
    const warnings = document.querySelectorAll('.dialog-wrap,.toast,.toast-content,.login-dialog,.verify-wrap,.error-tip');
    if (run.blocked() || [...warnings].some(node => visible(node) &&
        /登录|验证|频繁|限制|上限|明天再|操作异常|稍后再/.test(node.textContent))) {
      throw new Error('网站要求登录、验证或限制沟通，已停止。');
    }
  }
  async function wait(test, message, timeout = 5000) {
    const end = Date.now() + timeout;
    do {
      await run.checkpoint();
      check();
      const value = test();
      if (value) return value;
      await run.sleep(150);
    } while (Date.now() < end);
    check();
    throw new Error(message);
  }
  function jobId(link) {
    if (!link?.href) return '';
    return link.origin === origin ? link.pathname.match(/^\/job_detail\/([\w-]{1,128})\.html$/)?.[1] || '' : '';
  }
  function field(root, selector) {
    return dom.text(root.querySelector(selector), 120).replace(/[\u202a-\u202e\u2066-\u2069]/g, '');
  }
  function read(card) {
    const id = jobId(card.querySelector('a.job-name[href]'));
    const title = field(card, '.job-name');
    const company = field(card, '.boss-name');
    if (!id || !title || !company) return null;
    const tags = [...card.querySelectorAll('.job-info .tag-list li')].map(tag => dom.text(tag, 60)).filter(Boolean);
    return { id, title, company, tags:tags.join(' · '), salary:field(card, '.job-salary'), area:field(card, '.company-location'),
      path:dom.selector(card), link:origin + '/job_detail/' + id + '.html' };
  }
  function findCard(item) {
    const card = [...document.querySelectorAll(list)].find(node =>
      visible(node) && jobId(node.querySelector('a.job-name')) === item.id);
    const live = card && read(card);
    if (!live || ['title','company','salary','area'].some(key => live[key] !== item[key])) return null;
    return card;
  }
  function detailBox(item) {
    const card = findCard(item);
    if (!card?.classList.contains('active')) return null;
    const box = one(document, '.job-detail-container .job-detail-box');
    if (!box || jobId(box.querySelector('a.more-job-btn')) !== item.id ||
        field(box, '.job-detail-info .job-name') !== item.title) return null;
    return box;
  }
  function detail(item) {
    const box = detailBox(item);
    return box && one(box, '.job-detail-header .job-detail-op a.op-btn-chat');
  }
  function readDetails(item, box) {
    const desc = box.querySelector('.job-detail-body .desc');
    const labels = box.querySelectorAll('.job-detail-body .job-label-list li');
    item.skills = [...labels].filter(visible).map(tag => dom.text(tag, 60)).filter(Boolean).join(' · ');
    item.description = visible(desc) ? dom.clean(desc.innerText, 4000) : '';
    item.detailPath = dom.selector(box);
    const button = detail(item);
    if (button) item.buttonPath = dom.selector(button);
    item.action = button ? dom.text(button, 30) : '';
    if (item.action === '继续沟通' && ['未执行','预览'].includes(item.status)) item.status = '已沟通过';
  }
  async function inspectPage() {
    for (const item of items) {
      if (detailCount >= detailLimit) break;
      if (item.page !== pages || !findCard(item)) continue;
      detailCount++;
      run.progress('正在读取职位详情 ' + detailCount + ' / ' + detailLimit);
      try {
        await selectJob(item);
      } catch (error) {
        check();
        notices.push('详情未能核实，保留列表字段。' + error.message);
        if (send) throw new Error('详情异常，本次停止发送。');
        break;
      }
      await run.sleep(350);
    }
  }
  function unobstructed(node) {
    if (!visible(node) || node.matches('.disabled,[disabled],[aria-disabled=true]')) return false;
    const rect = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }
  function existingDialog() {
    return [...document.querySelectorAll(dialog)].some(visible);
  }
  const key = item => 'boss-greet:v1:' + item.id;
  async function selectJob(item) {
    await run.checkpoint();
    check();
    if (existingDialog()) throw new Error('请先处理已有的沟通弹窗。');
    const card = findCard(item);
    if (!card) throw new Error('职位列表已变化，请重新预览。');
    if (!card.classList.contains('active')) {
      const info = one(card, '.job-info');
      if (!info) throw new Error('无法定位职位卡片。');
      info.scrollIntoView({block:'center', behavior:'instant'});
      await run.sleep(200);
      check();
      if (findCard(item) !== card || !unobstructed(info)) throw new Error('职位卡片被遮挡或已更新。');
      info.click();
    }
    const box = await wait(() => detailBox(item), '未能核对右侧详情的职位 ID 和名称。');
    await run.sleep(200);
    check();
    if (box !== detailBox(item)) throw new Error('详情已切换。');
    readDetails(item, box);
  }
  async function greet(item) {
    await selectJob(item);
    const button = detail(item);
    if (!button) throw new Error('详情中没有可用的沟通按钮，已停止。');
    if (dom.text(button) !== '立即沟通') {
      if (dom.text(button) === '继续沟通') {
        item.status = '已沟通过';
        await storage.set({[key(item)]:'known'});
      } else {
        item.status = '按钮不可用';
        throw new Error('沟通按钮状态无法识别，已停止。');
      }
      return;
    }
    button.scrollIntoView({block:'center', behavior:'instant'});
    await run.sleep(300);
    check();
    // Reserve before the irreversible click. Never retry an uncertain delivery.
    const record = key(item);
    if ((await storage.get(record))[record]) {
      item.status = '本地已记录';
      return;
    }
    await storage.set({[record]:'pending'});
    try {
      await run.checkpoint();
      check();
      if (existingDialog() || detail(item) !== button || dom.text(button) !== '立即沟通' ||
          !unobstructed(button)) throw new Error('沟通目标发生变化或被遮挡，已停止。');
    } catch (error) {
      await storage.remove(record);
      throw error;
    }
    item.status = '待核实';
    button.click();
    const popup = await wait(() => {
      const node = one(document, dialog);
      const heading = node?.querySelector('.zp-start-chat-greet-header h3');
      return visible(heading) && /已向.*发送消息/.test(heading.textContent.replace(/\s/g, '')) && node;
    }, '未看到发送成功提示，已停止。', 7000);
    item.status = '已发送';
    item.action = '已向对方发送消息';
    await storage.set({[record]:'sent'});
    await run.checkpoint();
    check();
    const stay = one(popup, '.zp-start-chat-greet-footer .zp-start-chat-greet-btn:not(.zp-start-chat-greet-btn-primary)');
    if (!unobstructed(stay) || dom.text(stay) !== '留在此页') throw new Error('请手动处理发送成功弹窗。');
    stay.click();
    await wait(() => !existingDialog(), '弹窗尚未关闭，已停止。');
  }

  const jobs = new Map();
  const companies = new Set();
  const cards = () => [...document.querySelectorAll(list)].filter(visible);
  const signature = () => cards().map(card => jobId(card.querySelector('a.job-name'))).filter(Boolean).join(',');
  const empty = () => [...document.querySelectorAll('.job-list-container,.job-recommend-result')].some(node =>
    visible(node) && /暂无相关职位|没有找到相关职位|暂无职位|没有符合条件的职位/.test(node.innerText));
  const pageLimit = Math.min(10, Math.max(1, Number(options.pages) || 1));
  const rounds = Math.min(30, Math.max(0, Number(options.rounds) || 0));
  const maxJobs = 500;

  // Only accept a new, stable list on the jobs route. The input alone can still
  // contain a draft while the old recommendations are displayed.
  async function changeList(button, word = '') {
    const before = signature();
    const oldEmpty = empty();
    const previousIds = new Set(before.split(',').filter(Boolean));
    const message = word ? '未能核实新搜索结果。若网站已显示目标职位，清空站内搜索框后按当前列表采集。' : '翻页未出现新的职位列表，已保留之前的结果。';
    await run.checkpoint();
    check();
    transitioning = true;
    try {
      if (!visible(button) || button.closest('[disabled],[aria-disabled=true],.disabled') ||
          button.matches('a[target=_blank],a[href]:not([href=""]):not([href="#"]),button[type=submit]')) {
        throw new Error('此控件可能跳出当前页面，请手动操作后从当前列表采集。');
      }
      const query = word || verifiedQuery;
      if (query && input()?.value.trim() !== query) throw new Error(message);
      button.click();
      let last = null;
      let since = 0;
      await wait(() => {
        const now = signature();
        // Appending cards to old recommendations while typing is not a search result.
        const ids = new Set(now.split(','));
        const replaced = !word || !before || [...previousIds].some(id => !ids.has(id));
        const changed = now ? replaced && [...ids].some(id => !previousIds.has(id)) : !oldEmpty && empty();
        if (!changed || (query && input()?.value.trim() !== query)) {
          last = null;
          return false;
        }
        if (now !== last) {
          last = now;
          since = Date.now();
        }
        return Date.now() - since >= 450;
      }, message, 6500);
      start = location.href;
      if (word) verifiedQuery = word;
    } finally {
      transitioning = false;
    }
  }

  async function search(word) {
    const box = await wait(input, '未找到站内职位搜索框，请切换到职位列表。', 3000);
    if (box.disabled || box.readOnly || !['text','search'].includes(box.type)) throw new Error('当前搜索框不可用。');
    run.progress('正在提交站内搜索并核对结果…');
    box.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box, word);
    box.dispatchEvent(new Event('input', {bubbles:true}));
    box.dispatchEvent(new Event('change', {bubbles:true}));
    await run.sleep(200);
    check();
    const button = one(document, searchBox + ' .search-btn');
    if (!button || dom.text(button) !== '搜索') throw new Error('没有找到唯一的职位搜索按钮。');
    await changeList(button, word);
  }

  function pager() {
    const root = one(document, '.job-list-container');
    if (!root) return null;
    const buttons = [...root.querySelectorAll('button,a,[role=button]')].filter(node =>
      visible(node) && !node.closest('.job-card-wrap') &&
      (node.rel === 'next' || [node.getAttribute('aria-label'), node.title, dom.text(node)].includes('下一页')));
    return buttons.length === 1 ? buttons[0] : null;
  }

  function scrollBox() {
    for (let el = document.querySelector(list)?.parentElement; el && el !== document.body; el = el.parentElement) {
      if (/auto|scroll|overlay/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) return el;
    }
    return null;
  }

  async function scan() {
    await run.checkpoint();
    check();
    const fresh = [];
    for (const card of cards()) {
      if (jobs.size >= maxJobs) break;
      const job = read(card);
      if (!job || jobs.has(job.id)) continue;
      jobs.set(job.id, job);
      job.page = pages;
      job.round = scrolls;
      const text = [job.title, job.company, job.area, job.tags].join(' ').toLowerCase();
      if (options.include?.length && !options.include.some(word => text.includes(word))) continue;
      if (options.exclude?.some(word => text.includes(word))) continue;
      job.status = send ? '未执行' : '预览';
      fresh.push(job);
      items.push(job);
    }
    scanned = jobs.size;
    matched = items.length;
    if (!fresh.length) return;
    const history = await storage.get(fresh.map(key));
    for (const job of fresh) {
      const previous = history[key(job)];
      if (previous === 'known') job.status = '已沟通过';
      else if (previous) job.status = previous === 'sent' ? '已发送过' : '待核实';
    }
  }

  async function sendPage() {
    const targets = [];
    for (const job of items) {
      if (job.page !== pages || job.status !== '未执行') continue;
      if (!findCard(job)) job.status = '已离开列表';
      else if (companies.has(job.company)) job.status = '同公司跳过';
      else if (companies.size < limit) {
        companies.add(job.company);
        targets.push(job);
      }
    }
    if (!targets.length) return;
    await run.checkpoint();
    check();
    if (existingDialog()) throw new Error('请先处理已有的沟通弹窗。');
    const names = targets.map((job, i) => (i + 1) + '. ' + job.company + ' · ' + job.title + ' · ' + job.area + ' ' + job.salary);
    if (!window.confirm('确认向以下职位发送 BOSS 直聘设置的招呼语？点击确定后将依次发送，无法撤回。\n\n' + names.join('\n'))) {
      throw new Error('已取消，本组未发送。');
    }
    for (const [index, item] of targets.entries()) {
      current = item;
      run.progress('核对职位 ' + (index + 1) + ' / ' + targets.length);
      await greet(item);
      if (index + 1 < targets.length) await run.sleep(1200);
    }
  }

  // Reuse a verified preview only while the original results and search box survive.
  const proof = Symbol.for('PageWeave.bossJobs.search');
  function sameSearch() {
    const box = input();
    const saved = box?.[proof];
    return saved && saved.word === options.query && box.value.trim() === saved.word &&
      saved.url === location.href && saved.first === cards()[0] && saved.id === jobId(saved.first.querySelector('a.job-name'));
  }

  function rememberSearch() {
    const box = input(), first = cards()[0];
    if (!box || !first || !verifiedQuery || sameSearch()) return;
    const id = jobId(first.querySelector('a.job-name'));
    if (!id) return;
    box[proof] = {word:verifiedQuery, url:location.href, first, id};
    box.addEventListener('input', () => { delete box[proof]; }, {once:true});
  }

  async function batch() {
    check();
    if (options.fromEntry) {
      if (!options.query) throw new Error('缺少首页搜索词，已停止。');
      await wait(() => input()?.value.trim() === options.query,
        '结果页搜索词与首页提交内容不一致，未采集或发送。', 8000);
      verifiedQuery = options.query;
    } else if (options.query) {
      if (existingDialog()) throw new Error('请先处理已有的沟通弹窗。');
      if (sameSearch()) verifiedQuery = options.query;
      else await search(options.query);
    }
    await wait(() => cards().length || empty(), '未找到职位列表，请检查网站布局或登录状态。', 3500);
    rememberSearch();
    const seenPages = new Set();
    const deadline = Date.now() + 120000;
    while (pages < pageLimit) {
      const signatureNow = signature();
      if (!signatureNow && empty()) {
        notices.push('网站显示没有符合条件的职位。');
        break;
      }
      if (seenPages.has(signatureNow)) {
        notices.push('职位页重复，已停止翻页。');
        break;
      }
      seenPages.add(signatureNow);
      pages++;
      const before = scanned;
      await scan();
      let stalled = 0;
      for (let i = 0; i < rounds && scanned < maxJobs && Date.now() < deadline; i++) {
        await run.checkpoint();
        check();
        run.progress('第 ' + pages + ' 页 · 滚动 ' + (i + 1) + '/' + rounds + ' · 去重 ' + scanned + ' 个职位');
        const count = scanned;
        const step = await run.scrollStep({container:scrollBox(), autoContainer:false, pause:750});
        scrolls++;
        await scan();
        stalled = !step.moved && count === scanned ? stalled + 1 : 0;
        if (stalled >= 2) break;
      }
      if (scanned === before) {
        notices.push(scanned ? '本页无新增职位，已停止。' : '未读到可靠的职位 ID 和公司名称。');
        break;
      }
      await inspectPage();
      if (send) await sendPage();
      if (scanned >= maxJobs || Date.now() >= deadline) {
        notices.push('达到采集上限，已保留当前结果。');
        break;
      }
      if (pages >= pageLimit) break;
      check();
      const next = pager();
      if (!next || next.closest('[disabled],[aria-disabled=true],.disabled')) {
        notices.push('未发现可用的下一页，已结束。滚动加载的列表可增加滚动轮数。');
        break;
      }
      run.progress('正在核对第 ' + (pages + 1) + ' 页…');
      await changeList(next);
    }
    if (send && items.some(item => item.status === '未执行')) {
      notices.push('超过本次打招呼限额的职位只保留采集结果。');
    }
    if (!matched && scanned) notices.push('本地筛选没有匹配的职位。');
    if (send && matched && !companies.size) notices.push('没有可发送的职位，请查看每条记录的状态。');
    if (!send && matched) notices.push('仅采集，未发送。导出包含筛选后的所有结果页。');
  }

  document.addEventListener('visibilitychange', onVisibility);
  try {
    if (send) {
      await navigator.locks.request('pageweave-boss-greet', {ifAvailable:true}, async lock => {
        if (!lock) throw new Error('另一个标签正在打招呼。');
        await batch();
      });
    } else await batch();
  } catch (error) {
    notices.push(error.message || '运行中断。');
    if (current?.status === '待核实') notices.push('请到消息页核实最后一次发送结果，已阻止重复发送。');
  } finally {
    document.removeEventListener('visibilitychange', onVisibility);
  }
  return { items, notices, scanned, matched, pages, scrolls };
}

export const bossJobs = {
  id:'boss-jobs', name:'BOSS 直聘 · 搜索与打招呼', site:'BOSS 直聘首页或职位列表',
  moduleURL:import.meta.url, version:'2.0.0', icon:'chat', resetBeforeRun:true,
  origins:[site + '/*'],
  entry:{matches:isHome, submit:submitHome, result:isResults},
  matches(value) {
    try { return isHome(value) || isResults(value); }
    catch { return false; }
  },
  contextKey:value => new URL(value).pathname,
  pageHint(value) {
    return isHome(value) ? '已连接首页 · 请填写职位或公司，运行后将使用网站搜索框。' :
      '已连接职位列表 · 留空可直接采集当前结果。';
  },
  description:'从首页搜索职位，滚动浏览列表，逐个打开职位详情。可选用网站的招呼语联系招聘方。',
  hint:'城市沿用网站设置。发送前核对名单，成功后自动点击「留在此页」。结果支持卡片、表格和导出。',
  options:[
    {key:'query', label:'站内搜索', type:'text', default:'', placeholder:'首页必填 · 职位或公司'},
    {key:'mode', label:'运行方式', type:'select', default:'preview', choices:[['preview','仅采集职位'],['send','确认后自动打招呼']]},
    {key:'limit', label:'最多打招呼', type:'select', default:'3', choices:[['1','1 个职位'],['3','3 个职位'],['5','5 个职位']]},
    {key:'details', label:'打开详情', type:'select', default:'10', choices:[['0','仅列表'],['5','前 5 个'],['10','前 10 个'],['15','前 15 个'],['30','前 30 个'],['45','前 45 个']]},
    {key:'rounds', label:'每页向下滚动', type:'select', default:'5', choices:[['0','不滚动'],['5','5 轮'],['10','10 轮'],['20','20 轮'],['30','30 轮']]},
    {key:'pages', label:'有下一页时', type:'select', default:'1', choices:[['1','当前页'],['3','最多 3 页'],['5','最多 5 页'],['10','最多 10 页']]},
    {key:'include', label:'本地包含任一词（职位、公司、地区、标签）', type:'text', default:'', placeholder:'逗号分隔，留空不限'},
    {key:'exclude', label:'本地排除任一词', type:'text', default:'', placeholder:'例如 销售,实习'}
  ],
  prepareOptions(values = {}) {
    const words = value => String(value || '').toLowerCase().split(/[,，、;；\n]/).map(s => s.trim()).filter(Boolean);
    const query = String(values.query || '').trim();
    if (query.length > 80) throw new Error('站内搜索词最多 80 个字符。');
    return {
      query, details:Number(values.details ?? 10), pages:Number(values.pages || 1), rounds:Number(values.rounds ?? 5),
      mode:values.mode, limit:Number(values.limit ?? 3),
      include:words(values.include), exclude:words(values.exclude)
    };
  },
  cardView:{title:'职位', accent:'薪资', tags:'职位标签', subtitle:'公司', location:'地区', badge:'状态', link:'职位链接', body:'职位描述', skills:'技能要求'},
  columns:['职位','薪资','公司','地区','职位标签','状态','职位链接','采集页序','技能要求','职位描述','沟通状态'],
  filter:'状态',
  collect,
  extract(page) {
    const rows = page.items.map(job => ({
      '职位':job.title, '薪资':job.salary, '公司':job.company, '地区':job.area, '职位标签':job.tags,
      '状态':job.status, '采集页序':String(job.page), '累计滚动':String(job.round), '职位ID':job.id,
      '技能要求':job.skills || '', '职位描述':job.description || '', '沟通状态':job.action || '',
      '详情Path':job.detailPath || '', '职位链接':job.link, '卡片Path':job.path, '沟通Path':job.buttonPath || '', '来源':'https://www.zhipin.com/web/geek/jobs'
    }));
    return { rows, metrics:[['已读取',page.scanned],['匹配',page.matched],['详情',page.items.filter(job=>job.detailPath).length],['采集页',page.pages],['滚动',page.scrolls],['本次发送',rows.filter(row => row.状态 === '已发送').length]],
      notices:page.notices };
  }
};
