// Runs in the target tab's isolated world. Keep this function self-contained
// without referencing outer module constants (chrome.scripting serializes it).
async function collect(options = {}) {
  const { dom, structure, components, automation } = globalThis.PageWeave;
  const countThreads = () => {
    let total = 0;
    for (const box of document.querySelectorAll('bili-comments')) {
      total += box.shadowRoot?.querySelectorAll('bili-comment-thread-renderer').length || 0;
    }
    return total;
  };
  const reachedEnd = () => {
    for (const box of document.querySelectorAll('bili-comments')) {
      const footer = box.shadowRoot?.querySelector('#end,.no-more,#footer');
      if (footer && /没有更多评论|到底了/.test(footer.textContent || '')) return true;
    }
    return false;
  };

  if (automation) {
    const anchor = document.querySelector('bili-comments,#commentapp,#comment');
    if (countThreads() === 0 && automation.tapCount() === 0) {
      automation.progress('正在定位并触发评论区加载…');
      if (anchor) await automation.scrollToNode(anchor, 500);
      else await automation.scrollStep({ distance: Math.max(600, Math.floor(innerHeight * 0.9)), pause: 600 });
      await automation.waitFor(() => countThreads() > 0 || automation.tapCount() > 0, { timeout: 3600, interval: 150 });
    }

    if (options?.autoScroll !== false && (await automation.checkpoint())) {
      const maxRounds = Math.max(1, Math.min(Number(options?.maxRounds) || 10, 80));
      let idleRounds = 0;
      for (let round = 1; round <= maxRounds && (await automation.checkpoint()); round++) {
        const beforeDom = countThreads();
        const beforeTap = automation.tapCount();
        const tapInfo = beforeTap ? ' · 接口已捕获 ' + beforeTap + ' 批' : '';
        automation.progress('正在滚动加载评论 · DOM ' + beforeDom + ' 串' + tapInfo + '（第 ' + round + '/' + maxRounds + ' 轮）…');
        if (reachedEnd()) break;
        const moved = await automation.scrollStep({ pause: 500 });
        await automation.waitFor(
          () => countThreads() > beforeDom || automation.tapCount() > beforeTap || reachedEnd(),
          { timeout: 1200, interval: 110 }
        );
        const progressed = countThreads() > beforeDom || automation.tapCount() > beforeTap;
        if (!progressed) {
          idleRounds++;
          if (!moved.moved || idleRounds >= 2) break;
        } else {
          idleRounds = 0;
        }
      }
    }

    if (options?.expandReplies && (await automation.checkpoint())) {
      const triggers = [];
      for (const box of document.querySelectorAll('bili-comments')) {
        for (const thread of box.shadowRoot?.querySelectorAll('bili-comment-thread-renderer') || []) {
          const replies = thread.shadowRoot?.querySelector('bili-comment-replies-renderer')?.shadowRoot;
          if (!replies) continue;
          const more = replies.querySelector('#view-more,.view-more');
          if (!more) continue;
          const candidate = more.querySelector('bili-text-button') || more.querySelector('button');
          const btn = candidate?.shadowRoot?.querySelector('button') || candidate;
          const label = (more.textContent || '').replace(/\s+/g, ' ').trim();
          if (btn instanceof HTMLElement && /(查看|展开|共\s*\d+\s*条)/.test(label) && !/收起|登录/.test(label)) {
            triggers.push(btn);
          }
        }
      }
      const cap = Math.min(triggers.length, 40);
      for (let i = 0; i < cap && (await automation.checkpoint()); i++) {
        const beforeTap = automation.tapCount();
        automation.progress('正在展开楼中楼回复（' + (i + 1) + '/' + cap + '）…');
        await automation.clickSafe(triggers[i], 280);
        await automation.waitForTap(beforeTap, { timeout: 900, settle: 30 });
      }
    }
    automation.progress('正在合并接口响应与组件结构…');
  }

  const openRoots = [], limits = [];
  let bytes = 0, count = 0;
  function add(host, detail = false) {
    if (!host?.shadowRoot || !dom.allowed(host)) return;
    const part = detail ? structure(host, 320, 12000, true) : { html: '', truncated: false };
    bytes += part.html.length;
    openRoots.push({ ...components.locator(host), tag: host.localName, ...part });
    return host.shadowRoot;
  }
  function read(host) {
    const root = add(host);
    if (!root) return;
    count++;
    for (const field of root.querySelectorAll('bili-comment-user-info,bili-rich-text,bili-comment-action-buttons-renderer,bili-comment-pictures-renderer')) {
      add(field, true);
    }
  }
  outer: for (const box of document.querySelectorAll('bili-comments')) {
    const root = add(box);
    if (!root) continue;
    for (const thread of root.querySelectorAll('bili-comment-thread-renderer')) {
      const body = add(thread);
      if (!body) continue;
      read(body.querySelector('bili-comment-renderer'));
      const replies = add(body.querySelector('bili-comment-replies-renderer'));
      for (const el of replies?.querySelectorAll('bili-comment-reply-renderer') || []) {
        if (count >= 1500 || bytes > 5000000) break;
        read(el);
      }
      if (count >= 1500 || bytes > 5000000) {
        limits.push('DOM 组件采样达到 1,500 条上限（接口旁路数据不受此限）');
        break outer;
      }
    }
  }
  return { openRoots, limits };
}

const primary = 'bili-comment-renderer', child = 'bili-comment-reply-renderer';
const threadTag = 'bili-comment-thread-renderer';
const fields = new Set(['bili-comment-user-info', 'bili-rich-text', 'bili-comment-action-buttons-renderer', 'bili-comment-pictures-renderer']);
const address = root => [...root.hosts, root.selector];
const key = segments => JSON.stringify(segments);
const path = root => address(root).join(' >>> ');
const clean = s => String(s ?? '').replace(/\s+/gu, ' ').trim().slice(0, 12000);
const order = new Intl.Collator('en', { numeric: true });

function formatUnixSeconds(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n) || n <= 0) return '';
  return new Date(n * 1000).toLocaleString('zh-CN', { hour12: false });
}

function cleanPictureUrl(raw) {
  if (!raw) return '';
  try {
    const u = new URL(String(raw), 'https://www.bilibili.com');
    return /^https?:$/.test(u.protocol) ? u.origin + u.pathname : '';
  } catch {
    return '';
  }
}

// Parse in a detached inert template. Never insert captured markup into the UI.
function fragment(entry, emoji = true) {
  if (!entry) return null;
  const node = document.createElement('template');
  node.innerHTML = entry.html.slice(0, 32000);
  const part = node.content;
  for (const n of part.querySelectorAll('script,style,iframe,object,template,input,textarea,[data-private],.pw-private,[contenteditable],[hidden]')) n.remove();
  if (emoji) for (const n of part.querySelectorAll('img[alt]')) n.replaceWith(document.createTextNode(n.getAttribute('alt')));
  return part;
}

function picturePaths(entry) {
  const images = fragment(entry, false)?.querySelectorAll('img[src]') || [];
  const paths = new Set();
  for (const el of images) {
    const p = cleanPictureUrl(el.getAttribute('src'));
    if (p) paths.add(p);
  }
  return [...paths].join(' ');
}

function extractFromApiPackets(packets, page) {
  const threads = new Map();
  const seenIds = new Set();

  function ensureThread(rootId) {
    if (!threads.has(rootId)) threads.set(rootId, { root: null, replies: [] });
    return threads.get(rootId);
  }

  function buildApiRow(item, isReply, endpoint) {
    if (!item || typeof item !== 'object') return null;
    const id = String(item.rpid_str || item.rpid || '');
    if (!id || seenIds.has(id)) return null;
    seenIds.add(id);
    const user = clean(item.member?.uname);
    const uid = clean(item.member?.mid);
    const text = clean(item.content?.message);
    const pics = Array.isArray(item.content?.pictures) ?
      [...new Set(item.content.pictures.map(p => cleanPictureUrl(p?.img_src)).filter(Boolean))].join(' ') : '';
    if (!text && !pics && !user) return null;
    const loc = clean(String(item.reply_control?.location || '').replace(/^IP属地[：:]\s*/u, ''));
    return {
      id,
      rootId: String(item.root_str || item.root || '') || id,
      row: {
        '层级': isReply ? '回复' : '主评论',
        '作者': user,
        '正文': text,
        '点赞': item.like != null ? String(item.like) : '',
        '发布时间': formatUnixSeconds(item.ctime) || clean(item.reply_control?.time_desc),
        'IP属地': loc,
        '评论ID': id,
        '作者UID': uid,
        '图片地址': pics,
        '数据来源': '接口旁路',
        '主评论作者': '',
        '主评论正文': '',
        '主评论Path': '',
        '评论Path': endpoint + ' · $.data.replies[rpid=' + id + ']',
        '正文Path': endpoint + ' · $.content.message',
        '网页标题': page.title,
        '网页地址': page.url
      }
    };
  }

  function ingestRoot(raw, endpoint) {
    if (!raw || typeof raw !== 'object') return;
    const rootId = String(raw.rpid_str || raw.rpid || '');
    if (!rootId) return;
    const bucket = ensureThread(rootId);
    const mainEntry = buildApiRow(raw, false, endpoint);
    if (mainEntry) bucket.root = mainEntry.row;
    for (const sub of Array.isArray(raw.replies) ? raw.replies : []) {
      const subEntry = buildApiRow(sub, true, endpoint);
      if (subEntry) bucket.replies.push(subEntry.row);
    }
  }

  for (const pkt of packets || []) {
    const payload = pkt?.data;
    if (!payload || typeof payload !== 'object') continue;
    const data = payload.data && typeof payload.data === 'object' ? payload.data : payload;
    const endpoint = pkt.pathname || '/x/v2/reply';

    if (data.root && typeof data.root === 'object') {
      ingestRoot(data.root, endpoint);
      const rId = String(data.root.rpid_str || data.root.rpid || '');
      const bucket = rId ? ensureThread(rId) : null;
      for (const sub of Array.isArray(data.replies) ? data.replies : []) {
        const subEntry = buildApiRow(sub, true, endpoint);
        if (subEntry) (bucket || ensureThread(subEntry.rootId)).replies.push(subEntry.row);
      }
      continue;
    }

    const topList = [
      ...(Array.isArray(data.top_replies) ? data.top_replies : []),
      ...(data.upper?.top && typeof data.upper.top === 'object' ? [data.upper.top] : []),
      ...(Array.isArray(data.replies) ? data.replies : [])
    ];
    for (const item of topList) {
      const rootField = Number(item?.root || 0);
      if (rootField > 0 && String(rootField) !== String(item?.rpid || '')) {
        const subEntry = buildApiRow(item, true, endpoint);
        if (subEntry) ensureThread(subEntry.rootId).replies.push(subEntry.row);
      } else {
        ingestRoot(item, endpoint);
      }
    }
  }

  const rows = [];
  for (const [, { root, replies }] of threads) {
    if (root) rows.push(root);
    for (const rep of replies) {
      if (root) {
        rep['主评论作者'] = root['作者'];
        rep['主评论正文'] = root['正文'];
        rep['主评论Path'] = root['评论Path'];
      }
      rows.push(rep);
    }
  }
  return rows;
}

function signatureOf(row) {
  return row['层级'] + '|' + row['作者'] + '|' + row['正文'].slice(0, 80);
}

export function extractComments(page) {
  const notices = [...(page.limits || [])];
  const apiRows = extractFromApiPackets(page.tappedResponses, page);
  const covered = new Set(apiRows.map(signatureOf));

  const all = new Map(), leaves = new Map(), domRows = [];
  let incomplete = 0;
  for (const r of page.openRoots || []) {
    if (!Array.isArray(r?.hosts) || !r.hosts.every(h => typeof h === 'string') ||
        typeof r.selector !== 'string' || typeof r.html !== 'string') continue;
    all.set(key(address(r)), r);
    if (!fields.has(r.tag)) continue;
    const parent = key(r.hosts);
    if (!leaves.has(parent)) leaves.set(parent, new Map());
    leaves.get(parent).set(r.tag, r);
    if (r.truncated) incomplete++;
  }
  const groups = new Map();
  for (const [id, root] of all) {
    if (root.tag !== primary && root.tag !== child) continue;
    let thread;
    for (let len = root.hosts.length; len > 0; len--) {
      const candidate = all.get(key(root.hosts.slice(0, len)));
      if (candidate?.tag === threadTag) { thread = candidate; break; }
    }
    const group = thread ? path(thread) : path(root);
    if (!groups.has(group)) groups.set(group, []);
    const parts = leaves.get(id) || new Map();
    const body = parts.get('bili-rich-text');
    const rich = fragment(body);
    const contents = rich?.querySelector('#contents');
    const text = clean((contents || rich)?.textContent);
    const pictures = picturePaths(parts.get('bili-comment-pictures-renderer'));
    const author = fragment(parts.get('bili-comment-user-info'));
    const buttons = fragment(parts.get('bili-comment-action-buttons-renderer'));
    const user = clean(author?.querySelector('#user-name')?.textContent);
    if (!text && !pictures && !user) { incomplete++; continue; }
    groups.get(group).push({
      '层级': root.tag === primary ? '主评论' : '回复', '作者': user, '正文': text,
      '点赞': clean(buttons?.querySelector('#like #count')?.textContent),
      '发布时间': clean(buttons?.querySelector('#pubdate')?.textContent),
      'IP属地': '', '评论ID': '', '作者UID': '',
      '图片地址': pictures, '数据来源': '页面组件',
      '主评论作者': '', '主评论正文': '', '主评论Path': '',
      '评论Path': path(root), '正文Path': body ? path(body) + (contents ? ' >>> #contents' : '') : '',
      '网页标题': page.title, '网页地址': page.url
    });
  }
  for (const [, items] of [...groups].sort(([x], [y]) => order.compare(x, y))) {
    const parent = items.find(row => row['层级'] === '主评论');
    if (parent && !covered.has(signatureOf(parent))) {
      covered.add(signatureOf(parent));
      domRows.push(parent);
    }
    for (const row of items.filter(row => row !== parent).sort((x, y) => order.compare(x['评论Path'], y['评论Path']))) {
      if (parent && row['层级'] === '回复') {
        row['主评论作者'] = parent['作者'];
        row['主评论正文'] = parent['正文'];
        row['主评论Path'] = parent['评论Path'];
      }
      if (!covered.has(signatureOf(row))) {
        covered.add(signatureOf(row));
        domRows.push(row);
      }
    }
  }

  // Put pre-rendered DOM comments first, followed by newly tapped API stream records in order.
  const rows = [...domRows, ...apiRows];
  if (incomplete && !apiRows.length) notices.push('部分页面组件被截断或缺少字段。');
  if (!rows.length) notices.push('当前页面未采集到评论，请确认已打开 B 站视频或动态详情页且评论区可见。');
  const roots = rows.filter(r => r['层级'] === '主评论').length;
  const metrics = [['已读取', rows.length], ['主评论', roots], ['回复', rows.length - roots]];
  if (apiRows.length) metrics.push(['接口捕获', apiRows.length]);
  return { rows, notices, metrics };
}

export const comments = {
  moduleURL: import.meta.url,
  id: 'video-comments',
  name: '视频评论提取',
  site: 'B 站 · 视频页',
  version: '1.2.0',
  icon: 'chat',
  origins: ['https://*.bilibili.com/*'],
  networkTap: {
    urlIncludes: ['/x/v2/reply/'],
    methods: ['GET'],
    allowJsonp: true,
    maxPackets: 400
  },
  description: '主环境旁路监听 WBI 签名评论接口 + Shadow DOM 组件双模提取，不受虚拟列表卸载影响，完整保留评论 ID、UID、IP 属地、精确时间与全文。',
  hint: '无需打开 F12。点击运行后自动滚动触发原生签名请求并旁路收割 JSON，随时可暂停或结束。',
  options: [
    { key: 'autoScroll', label: '自动滚动触发评论加载', type: 'boolean', default: true },
    { key: 'expandReplies', label: '自动点击展开楼中楼回复', type: 'boolean', default: false },
    {
      key: 'maxRounds', label: '最大滚动轮数', type: 'select', default: '10',
      choices: [['5', '5 轮（快速）'], ['10', '10 轮（推荐）'], ['25', '25 轮（深度）'], ['50', '50 轮']]
    }
  ],
  columns: ['层级', '作者', '正文', '点赞', '发布时间'],
  filter: '层级',
  matches: url => /^https?:\/\/(?:[\w-]+\.)*bilibili\.com(?::\d+)?\//i.test(url),
  collect,
  extract: extractComments
};
