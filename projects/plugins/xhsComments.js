import {mergePost} from '../notes/model.js';
// PageWeave · 小红书帖子评论。独立的项目模块，使用当前标签中已经呈现的内容。
// collect is injected as a standalone function. No page scripts, API replay or stored credentials.

function prepareOptions(input = {}) {
  function number(key, label, fallback, min, max) {
    const value = Number(String(input[key] ?? fallback).trim());
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(label + '请输入 ' + min + ' 至 ' + max + ' 的整数。');
    }
    return value;
  }

  const words = s => [
    ...new Set(
      String(s || '')
        .normalize('NFKC')
        .toLowerCase()
        .split(/[,，、\n;；|]/u)
        .map(w => w.trim())
        .filter(Boolean)
    )
  ];

  return {
    preview: input.mode === 'preview',
    authors: words(input.noteAuthors),
    searchWords: [...new Set(String(input.searchWords||'').split(/[,，、\n;；|]/u).map(w=>w.trim()).filter(Boolean))],
    interval: number('interval', '操作间隔', 3, 2, 120) * 1000,
    duration: number('duration', '运行时间', 180, 5, 3600) * 1000,
    notes: number('notes', '最多帖子数', 5, 1, 50),
    perNote: number('perNote', '每帖最多读取条数', 80, 1, 500),
    titles: words(input.titleWords),
    words: words(input.commentWords),
    matchField: input.matchField || 'body',
    age: ({ today: 'today', week: 'week', month: 'month' })[input.age] || 'all',
    includeReplies: input.includeReplies !== false,
    expand: input.expand === true,
    scroll: input.scroll !== false
  };
}

async function collect(opts, archive = null) {
  const { automation: run, dom } = globalThis.PageWeave;
  const start = Date.now();
  const firstURL = new URL(archive?.url || location.href);
  const source = firstURL.origin + firstURL.pathname;
  const search = firstURL.searchParams.get('keyword')
    || firstURL.searchParams.get('query')
    || (archive?.title || document.title).match(/^(.+?)\s*[-_]\s*小红书搜索/)?.[1]
    || '';

  const job = !archive && run.task?.();
  const posts = new Map();
  const rows = [];
  const seen = new Set();
  const visited = new Set(job?.completed || []);
  const notices = new Set();

  let sent = 0;
  let failedSave = false;
  let restricted = false;

  async function save(extra = {}) {
    if (!job) return;
    try {
      await run.persist({
        rows: rows.slice(sent),
        posts: [posts.get(extra.partial || extra.complete)].filter(Boolean),
        ...extra
      });
      sent = rows.length;
    } catch (err) {
      failedSave = true;
      throw err;
    }
  }

  let pausedMs = 0;
  let nextAction = 0;
  let reason = '';
  let read = 0;
  let opened = 0;
  let unknownTime = 0;
  let chars = 0;

  const now = () => Date.now() - pausedMs;
  const remain = () => opts.duration - (now() - start);
  const clean = (s, n = 500) => dom.clean(s ?? '', n);
  const normalize = s => String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const matches = (s, terms) => !terms.length || terms.some(word => normalize(s).includes(word));
  const visible = e => (
    archive
      ? !!e && dom.allowed(e)
      : !!e?.isConnected && e.getClientRects().length > 0 && dom.allowed(e) && getComputedStyle(e).visibility !== 'hidden'
  );
  const find = (root, selector) => [...(root?.querySelectorAll(selector) || [])].find(visible);
  const get = (root, selector, n = 500) => dom.text(find(root, selector), n);
  const noteId = path => path.match(/^\/(?:explore|search_result(?:_ai)?|discovery\/item)\/([a-zA-Z0-9_-]{6,80})(?:\/|$)/)?.[1] || '';

  const detailSelector = '#noteContainer, .note-detail-mask .note-container, .note-container, [data-testid="note-detail"]';
  const threadSelector = '.comments-container, .comments-list, .comment-list, [data-testid="comments-list"]';
  const itemSelector = '.comment-item, [id^="comment-"][data-comment-id], [data-testid="comment-item"]';

  const activeDetail = () => (
    find(document, detailSelector)
    || find(document, threadSelector)?.closest('.note-detail-mask, .note-scroller')
    || (noteId(location.pathname) && find(document, threadSelector) ? document.body : null)
  );

  let phase = '准备读取';
  let lastUpdate = 0;

  function progress(text = phase) {
    phase = text;
    lastUpdate = now();
    const leftSec = Math.max(0, Math.ceil(remain() / 1000));
    run.progress(`${text} · ${opened} 帖 / 已读 ${read} / 命中 ${rows.length} · 剩余 ${leftSec} 秒`);
  }

  const halt = text => {
    reason ||= text;
    return false;
  };

  function blocked() {
    if (run.blocked?.()) return true;
    const gateSelector = '.login-container, .login-modal, .login-mask, .captcha-container, .verify-dialog, #captcha, .security-verify';
    if (find(document, gateSelector)) return true;
    const alert = find(document, '[role="alert"], .error-container, .error-page, .reds-toast, .verify-container');
    return !!alert && /验证|频繁|稍后再试|禁止访问|请先登录|访问异常|访问受限/.test(alert.textContent);
  }

  function valid() {
    if (archive) return true;
    if (reason || run.stopped()) return false;
    if (remain() <= 0) return halt('已到运行时限。');
    if (document.hidden) return halt('已离开目标标签页，停止采集。');
    if (location.origin !== firstURL.origin || blocked()) {
      restricted = true;
      return halt('页面要求登录、验证或限制访问，已暂停。');
    }
    if (read >= 2500 || chars > 4500000) {
      return halt('达到单次数据量上限，已保留已读内容。');
    }
    return true;
  }

  async function gate() {
    if (reason || run.stopped()) return false;
    if (run.paused()) {
      const before = Date.now();
      if (!await run.checkpoint()) return false;
      pausedMs += Date.now() - before;
    }
    return valid();
  }

  // The same minimum interval is applied to opening, scrolling, expanding and closing.
  // Short status checks never issue site requests.
  async function wait(ms) {
    const untilTime = now() + ms;
    while (await gate()) {
      if (now() - lastUpdate >= 1000) progress();
      const left = untilTime - now();
      if (left <= 0) return true;
      await new Promise(resolve => setTimeout(resolve, Math.max(1, Math.min(left, remain(), 180))));
    }
    return false;
  }

  async function until(test, ms) {
    const end = now() + ms;
    while (await gate()) {
      const hit = test();
      if (hit) return hit;
      if (now() >= end || !await wait(220)) break;
    }
    return null;
  }

  async function act(label, action) {
    progress(label);
    if (!await wait(Math.max(0, nextAction - now()))) return false;
    if (!valid() || !action()) return false;
    nextAction = now() + opts.interval;
    return true;
  }

  function timeOK(value) {
    if (opts.age === 'all') return true;
    const base = new Date();
    const today = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    const t = String(value || '').trim();
    let date = null;
    let m;

    if (/刚刚|刚才|今天/.test(t)) {
      date = base;
    } else if (/昨天|前天/.test(t)) {
      date = new Date(+today - (/昨天/.test(t) ? 1 : 2) * 86400000);
    } else if ((m = t.match(/(\d+)\s*(秒钟?|分钟|小时|天|周)前/))) {
      const units = {
        秒: 1000,
        秒钟: 1000,
        分钟: 60000,
        小时: 3600000,
        天: 86400000,
        周: 604800000
      };
      date = new Date(+base - Number(m[1]) * units[m[2]]);
    } else if ((m = t.match(/(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})日?/))) {
      date = new Date(Number(m[1] || base.getFullYear()), Number(m[2]) - 1, Number(m[3]));
      if (!m[1] && date > base) date.setFullYear(date.getFullYear() - 1);
      if (date.getMonth() !== Number(m[2]) - 1 || date.getDate() !== Number(m[3])) date = null;
    }

    if (!date) {
      unknownTime++;
      return false;
    }

    const floor = new Date(today);
    floor.setDate(floor.getDate() - (opts.age === 'week' ? 6 : opts.age === 'month' ? 29 : 0));
    return date >= floor && date <= base;
  }

  function media(node) {
    const raw = node?.currentSrc || node?.getAttribute('src') || node?.getAttribute('data-src') || node?.getAttribute('poster');
    if (!raw || raw.length > 2048) return '';
    try {
      const u = new URL(raw, firstURL);
      if (u.protocol !== 'https:' || u.port || !/(^|\.)(xhscdn\.com|xiaohongshu\.com)$/i.test(u.hostname)) return '';
      return dom.url(u.href);
    } catch {
      return '';
    }
  }

  function ratio(img) {
    const r = img?.naturalWidth / img?.naturalHeight;
    return Number.isFinite(r) && r > 0 ? String(Math.round(r * 1000) / 1000) : '';
  }

  function pathFor(node) {
    const a = archive?.partial?.anchor;
    if (!node) return '';
    if (!a?.path || !a.node.contains(node)) return dom.selector(node);
    const tail = [];
    for (let el = node; el && el !== a.node; el = el.parentElement) {
      let n = 1;
      for (let sib = el.previousElementSibling; sib; sib = sib.previousElementSibling) {
        if (sib.localName === el.localName) n++;
      }
      tail.unshift(el.localName + ':nth-of-type(' + n + ')');
    }
    return [a.path, ...tail].join(' > ');
  }

  function profile(link) {
    return link?.getAttribute('href')?.match(/\/user\/profile\/([\w-]+)/)?.[1] || '';
  }

  const numeric = s => (/\d/.test(s || '') ? s : '');

  function remember(note) {
    const card = note.card;
    const root = note.root;
    const post = {
      帖子ID: note.id,
      帖子链接: note.url || firstURL.origin + '/explore/' + encodeURIComponent(note.id),
      帖子标题: note.title,
      帖子作者: note.author,
      作者头像: note.avatar || card?.avatar || '',
      帖子正文: note.body || '',
      话题: note.tags || '',
      发布时间: note.published || card?.published || '',
      类型: note.video || card?.video ? '视频' : '图文',
      封面: note.cover || card?.cover || '',
      宽高比: note.ratio || card?.ratio || '',
      图片列表: (note.pictures || []).join('\n'),
      点赞: numeric(note.likes) || numeric(card?.likes),
      收藏: numeric(note.collects),
      评论总数: numeric(note.total),
      搜索词: clean(search, 160),
      帖子Path: note.path,
      详情Path: root ? pathFor(root) : '',
      正文Path: note.bodyPath || '',
      采集状态: root ? (archive?.partial ? '历史片段' : '已读详情') : '仅列表',
      采集时间: archive?.at || new Date().toISOString()
    };
    posts.set(note.id, post);
    return post;
  }

  function cardInfo(card) {
    const link = card.querySelector('a.cover[href]')
      || card.querySelector('a.title[href],a[href*="/explore/"],a[href*="/search_result/"]');
    if (!link || link.hasAttribute('download')) return null;

    let url;
    try {
      url = new URL(link.getAttribute('href'), firstURL);
    } catch {
      return null;
    }

    if (url.origin !== firstURL.origin) return null;
    const id = noteId(url.pathname);
    const title = get(card, '.footer .title, .title, [data-testid="note-title"]') || clean(card.querySelector('img')?.alt);
    const author = get(card, '.author-wrapper .name, .author .name', 120);
    if (!id || !matches(title, opts.titles) || !matches(author, opts.authors)) return null;

    const img = card.querySelector('a.cover img, img.cover, .cover img');
    return {
      id,
      link,
      title,
      author,
      cover: media(img),
      ratio: ratio(img),
      avatar: media(card.querySelector('.author-avatar, .author img')),
      video: !!card.querySelector('.play-icon,video,.video-icon'),
      path: pathFor(card),
      published: get(card, '.footer .time', 60),
      likes: get(card, '.like-wrapper .count', 30)
    };
  }

  const cards = () => [...(archive?.root || document).querySelectorAll('section.note-item, #exploreFeeds .note-item, .feeds-container .note-item')]
    .filter(visible)
    .map(cardInfo)
    .filter(Boolean);

  function openCard(card) {
    const a = card.link;
    if (
      !visible(a)
      || !['', '_self', '_blank'].includes((a.target || '').toLowerCase())
      || noteId(new URL(a.href).pathname) !== card.id
      || new URL(a.href).origin !== firstURL.origin
    ) {
      return false;
    }
    // Let the site's own in-page preview handle the click. Do not leave this
    // document by following a plain link when no preview handler is present.
    const keepPage = event => {
      if (event.composedPath().includes(a)) event.preventDefault();
    };
    window.addEventListener('click', keepPage);
    try {
      a.click();
    } finally {
      window.removeEventListener('click', keepPage);
    }
    return true;
  }

  function controlsEnabled(element) {
    return (
      visible(element)
      && !element.matches(':disabled,[disabled],[aria-disabled="true"]')
      && !element.closest('form, a[href], [contenteditable], [role="textbox"]')
    );
  }

  const moreSelector = '.reply-container .show-more, .reply-container .more-replies, .expand-reply, .show-more-replies, .replies .show-more';

  function expansion(area, used) {
    return [...area.querySelectorAll(moreSelector)].find(el => (
      controlsEnabled(el)
      && /^(?:展开|查看更多|查看剩余|查看全部|更多).{0,16}(?:条回复|回复|条评论)/.test(normalize(el.textContent))
      && (used.get(el) || 0) < 3
    ));
  }

  function scroller(area, root) {
    for (let el = area; el && el !== document.body; el = el.parentElement) {
      if (/(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 2) {
        return el;
      }
      if (el === root) break;
    }
    return (
      find(root, '.note-scroller, .comments-scroll, .comment-scroll')
      || (
        root.matches('.note-scroller')
          ? root
          : noteId(location.pathname) && !root.closest('.note-detail-mask')
            ? document.scrollingElement
            : null
      )
    );
  }

  function textWithEmoji(el, limit = 3000) {
    if (!el) return '';
    const bits = [];
    const walk = n => {
      if (n.nodeType === 3) {
        if (!archive || n.data.trim()) bits.push(archive ? n.data.trim() + ' ' : n.data);
        return;
      }
      if (!(n instanceof Element) || !dom.allowed(n)) return;
      if (n.localName === 'img') {
        bits.push(n.alt || (n.classList.contains('note-content-emoji') ? '[表情]' : '[图片]'));
      } else if (n.localName === 'br') {
        bits.push(' ');
      } else {
        for (const c of n.childNodes) walk(c);
      }
    };
    walk(el);
    return bits
      .join('')
      .split(/\n+/)
      .map(x => clean(x, limit))
      .filter(Boolean)
      .join('\n')
      .slice(0, limit);
  }

  const own = (item, sel) => [...item.querySelectorAll(sel)].find(el => el.closest(itemSelector) === item && visible(el));

  function parseRow(item) {
    const body = own(item, '.content .note-text, .comment-content .note-text, .content, .comment-content, [data-testid="comment-content"]');
    const picture = media(own(item, '.comment-image img,.comment-img img,.image-container img,.comment-image-container img'));
    const text = textWithEmoji(body) || (picture ? '[图片]' : '');
    const author = dom.text(own(item, '.author-wrapper .name, .author .name, .user-name, a.name, [data-testid="user-name"]'), 120);
    const published = dom.text(own(item, '.info .date, .date, .publish-time, time'), 80);
    const like = dom.text(own(item, '.like-wrapper .count, .like .count, .like-count'), 30);
    const rawId = item.getAttribute('data-comment-id') || item.id?.replace(/^comment-/, '') || '';
    const id = /^[\w-]{1,80}$/.test(rawId) ? rawId : '';
    return {
      author,
      text,
      published,
      profile: profile(own(item, '.author a.name,a.name')),
      like: numeric(like),
      id,
      body,
      picture,
      avatar: media(own(item, '.avatar img,img.avatar-item,.author-avatar')),
      replies: numeric(dom.text(own(item, '.interactions .reply .count'), 25))
    };
  }

  function readItems(area, note, limit) {
    const items = [...area.querySelectorAll(itemSelector)].filter(visible);
    const parsed = new Map();
    const parse = el => {
      if (!parsed.has(el)) parsed.set(el, parseRow(el));
      return parsed.get(el);
    };

    let n = 0;
    for (const item of items) {
      if (n >= limit || !valid()) break;
      const sub = item.matches('.comment-item-sub,.sub-comment,.reply-item')
        || !!item.closest('.reply-container, .sub-comment-list, .reply-list, .replies');
      if (sub && !opts.includeReplies) continue;

      const thread = item.closest('.parent-comment, .comment-thread, [data-testid="comment-thread"]');
      const root = sub && thread && thread.querySelector(itemSelector);
      const parent = root && root !== item && !root.closest('.reply-container,.reply-list,.replies')
        ? parse(root)
        : null;
      const entry = parse(item);
      if (!entry.text) continue;

      const unique = JSON.stringify([
        note.id,
        !!sub,
        entry.id || [parent?.id || parent?.text, entry.author, entry.text, entry.published]
      ]);
      if (seen.has(unique)) continue;
      seen.add(unique);
      n++;
      read++;

      const field = opts.matchField === 'author'
        ? entry.author
        : opts.matchField === 'both'
          ? entry.author + ' ' + entry.text
          : entry.text;
      if (!matches(field, opts.words) || !timeOK(entry.published)) continue;

      const row = {
        层级: sub ? '回复' : '主评论',
        作者: entry.author,
        作者标识: note.profile && entry.profile === note.profile ? '作者' : '',
        评论头像: entry.avatar,
        评论图片: entry.picture,
        回复数: entry.replies,
        正文: entry.text,
        点赞: entry.like,
        发布时间: entry.published,
        帖子标题: note.title,
        帖子作者: note.author,
        搜索词: clean(search, 160),
        帖子链接: note.url,
        帖子ID: note.id,
        命中词: opts.words.filter(w => normalize(field).includes(w)).join('、'),
        主评论作者: parent?.author || '',
        主评论正文: parent?.text || '',
        评论ID: entry.id,
        主评论ID: parent?.id || '',
        数据来源: archive?.partial ? '历史片段' : archive ? '结构快照' : '当前网页',
        评论Path: pathFor(item),
        正文Path: pathFor(entry.body),
        主评论Path: parent ? pathFor(root) : '',
        帖子Path: note.path,
        采集时间: archive?.at || new Date().toISOString()
      };
      chars += JSON.stringify(row).length;
      rows.push(row);
    }
    return n;
  }

  function preview(note) {
    const post = remember(note);
    rows.push({
      ...post,
      层级: '帖子',
      作者: note.author,
      正文: note.title,
      点赞: note.likes || '',
      发布时间: post['发布时间'],
      搜索词: post['搜索词'],
      帖子链接: post['帖子链接'],
      帖子ID: note.id,
      帖子Path: note.path,
      采集时间: new Date().toISOString()
    });
  }

  function noteInfo(root, card) {
    const id = card?.id || noteId(firstURL.pathname) || noteId(location.pathname) || root.getAttribute('data-note-id') || 'current';
    const title = get(root, '#detail-title, .note-content .title, .note-title') || card?.title || '';
    const author = get(root, '.author-container .username, .author-container .name, .note-author .name, .author-wrapper .username', 120)
      || card?.author
      || '';
    const desc = find(root, '#detail-desc,.note-content .desc,[data-testid="note-desc"]');
    const video = root.querySelector('.media-container video,.player-container video');
    const slides = [...root.querySelectorAll('.media-container .swiper-slide:not(.swiper-slide-duplicate) img,.media-container > img,.media-container .image-viewer img')];
    if (!slides.length && !video) {
      slides.push(...root.querySelectorAll('.note-slider-img img,.media-container .img-container img'));
    }
    const pictures = [...new Set(slides.map(media).filter(Boolean))].slice(0, 32);
    const eng = root.querySelector('.interactions.engage-bar,.engage-bar-container,.interact-container');
    const total = get(root, '.comments-container .total,.comments-el .total', 60).match(/[\d,.]+[万亿+]?/)?.[0];
    const tags = [...new Set(Array.from(desc?.querySelectorAll('a.tag,#hash-tag') || [], e => dom.text(e, 90)).filter(Boolean))]
      .slice(0, 40)
      .join(' ');

    return {
      root,
      card,
      id,
      title,
      author,
      profile: profile(root.querySelector('.author-container a.name,.author-wrapper .info a.name')),
      path: card?.path || pathFor(root),
      avatar: media(root.querySelector('.author-container img.avatar-item,.author-wrapper .avatar-container img,.note-author img')),
      body: textWithEmoji(desc, 9000),
      bodyPath: desc ? pathFor(desc) : '',
      tags,
      published: get(root, '.note-content .bottom-container .date,.note-content .date,.publish-date', 100),
      video: !!video,
      cover: card?.cover || media(video) || pictures[0] || '',
      pictures,
      ratio: card?.ratio || ratio(slides[0]),
      likes: get(eng, '.like-wrapper .count', 32),
      collects: get(eng, '.collect-wrapper .count', 32),
      total: total || get(eng, '.chat-wrapper .count', 32),
      url: id === 'current' ? source : firstURL.origin + '/explore/' + encodeURIComponent(id)
    };
  }

  const noComments = area => (
    !!find(area, '.no-comments, .empty-comments, .comments-empty')
    || /暂[时无]*没有评论|暂无评论|还没有评论|快来抢沙发/.test(get(area, '.empty,.end-container,.comment-empty,.no-comment', 80))
  );

  async function collectNote(root, card) {
    if (!card) card = cards().find(x => x.id === noteId(firstURL.pathname)) || null;
    const note = noteInfo(root, card);
    remember(note);
    const same = () => visible(root) && (!noteId(location.pathname) || noteId(location.pathname) === note.id);

    if (!card && (!matches(note.title, opts.titles) || !matches(note.author, opts.authors))) {
      halt('当前帖子未命中标题或帖子作者条件。');
      return;
    }

    opened++;
    if (opts.preview) {
      preview(note);
      await save({ complete: note.id });
      return;
    }

    await save({ partial: note.id });
    const used = new WeakMap();
    let count = 0;
    let still = 0;
    let emptyAttempts = 0;

    progress('正在读取第 ' + opened + ' 帖评论');
    const areaFor = () => find(root, threadSelector) || (find(root, itemSelector) ? root : null);

    await until(() => {
      const list = areaFor();
      return !same() || (list && (find(list, itemSelector) || noComments(list))) || noComments(root);
    }, 3800);

    if (same()) {
      Object.assign(note, noteInfo(root, card));
      remember(note);
    }

    while (await gate()) {
      if (!same()) {
        halt('帖子已切换，已保留此前采集结果。');
        break;
      }

      const area = areaFor();
      if (!area && noComments(root)) break;

      if (area) {
        const delta = readItems(area, note, opts.perNote - count);
        count += delta;
        if (rows.length > sent && job) await save({ partial: note.id });
        if (delta) {
          still = 0;
          emptyAttempts = 0;
        }
        progress('第 ' + opened + ' 帖已读 ' + count + ' 条');
        if (count >= opts.perNote || !valid() || noComments(area)) break;

        if (opts.expand && opts.includeReplies) {
          const button = expansion(area, used);
          const expanded = button && await act('展开已显示的回复', () => {
            if (!same() || !controlsEnabled(button) || !area.contains(button)) return false;
            used.set(button, (used.get(button) || 0) + 1);
            button.click();
            return true;
          });
          if (expanded) {
            await wait(Math.min(1400, opts.interval));
            continue;
          }
        }

        if ((count && find(area, '.end-container,.list-end,.no-more')) || !opts.scroll) break;
      }

      if (!opts.scroll) break;
      if (still >= 2 || emptyAttempts >= 4) break;

      const box = scroller(area || root, root);
      if (!box) {
        if (count) break;
        emptyAttempts++;
        if (!await wait(800)) break;
        continue;
      }

      const before = box.scrollTop;
      const height = box.scrollHeight;
      const scrolled = await act('滚动评论区', () => {
        if (!same() || !box.isConnected) return false;
        box.scrollTop += Math.max(280, Math.floor(box.clientHeight * 0.85));
        return true;
      });
      if (!scrolled) break;

      if (!await wait(Math.min(1800, opts.interval))) break;
      if (!count) emptyAttempts++;
      if (Math.abs(before - box.scrollTop) < 2 && height === box.scrollHeight) {
        still++;
      } else {
        still = 0;
      }
    }

    if (count >= opts.perNote) notices.add('有帖子达到每帖条数上限。');
    if (!count && valid() && !noComments(areaFor() || root)) {
      if (job && !noComments(root)) halt('未能确认评论区是否加载完成，已保留本帖断点。');
      notices.add('部分帖子未识别到可读取的文字评论，可能尚未加载、已关闭评论或页面结构不同。');
    }
    if (valid()) {
      remember(noteInfo(root, card));
      await save({ complete: note.id });
    }
  }

  async function closePreview(root) {
    const mask = root.closest('.note-detail-mask, .note-detail-container, .note-detail-wrapper, [role="dialog"]') || root;
    const btn = find(mask, '.close-circle, .note-close, .close-icon, [aria-label="关闭"], .close')
      || find(document, 'body > .close-circle, .note-detail-mask > .close, #app > .close-circle');
    if (!btn || !controlsEnabled(btn)) return false;

    const closed = await act('返回搜索列表', () => {
      if (!visible(root) || !controlsEnabled(btn) || btn.closest(threadSelector)) return false;
      btn.click();
      return true;
    });
    if (!closed) return false;

    return !!await until(() => !visible(root) && !activeDetail(), 4500);
  }

  function listUnchanged() {
    const u = new URL(location.href);
    return (
      u.pathname === firstURL.pathname
      && ['keyword', 'query'].every(key => u.searchParams.get(key) === firstURL.searchParams.get(key))
    );
  }

  async function runList() {
    let idle = 0;
    let scrolls = 0;
    opened = visited.size;
    if (opened >= opts.notes) return;

    while (await gate()) {
      if (!listUnchanged() || activeDetail()) {
        halt('网页位置已变化，停止切换帖子。');
        break;
      }

      const available = cards().filter(c => !visited.has(c.id));
      const pending = job?.partial && !visited.has(job.partial);
      const card = pending ? available.find(c => c.id === job.partial) : available[0];

      if (!card) {
        if (!opts.scroll || idle >= 2 || scrolls >= 20) {
          if (pending) halt('未找到上次中断的帖子，已保留断点。请确认原列表，或保留历史并从头更新。');
          break;
        }
        const height = document.documentElement.scrollHeight;
        const top = window.scrollY;
        const last = Array.from(document.querySelectorAll('section.note-item')).filter(visible).at(-1);
        const scrolled = await act('查找下一组帖子', () => {
          if (!listUnchanged() || activeDetail()) return false;
          if (last) last.scrollIntoView({ block: 'end', behavior: 'instant' });
          else window.scrollBy(0, Math.max(450, innerHeight * 0.85));
          return true;
        });
        if (!scrolled) break;
        scrolls++;
        if (!await wait(1500)) break;
        if (height === document.documentElement.scrollHeight && top === window.scrollY) idle++;
        continue;
      }

      visited.add(card.id);
      idle = 0;

      if (opts.preview) {
        preview({ ...card, url: firstURL.origin + '/explore/' + card.id });
        opened++;
        await save({ complete: card.id });
      } else {
        remember(card);
        await save({ partial: card.id });

        const openedCard = await act('打开第 ' + (opened + 1) + ' 帖', () => (
          listUnchanged() && !activeDetail() && openCard(card)
        ));
        if (!openedCard) {
          if (valid()) halt('无法打开选中的帖子，请手动打开帖子后再运行。');
          break;
        }

        const root = await until(activeDetail, 6200);
        if (!root) {
          if (valid()) halt('未检测到站内帖子弹窗。请在帖子详情页直接运行。');
          break;
        }

        await wait(450);
        if (!await gate()) break;

        if (noteId(location.pathname) && noteId(location.pathname) !== card.id) {
          halt('打开的帖子与所选卡片不一致，已停止。');
          break;
        }

        await collectNote(root, card);
        if (!valid()) break;

        if (!await closePreview(root)) {
          if (valid()) halt('未检测到安全的关闭按钮，保留在当前帖子。');
          break;
        }
        await until(listUnchanged, 1500);
      }

      if (opened >= opts.notes) break;
    }
  }

  if (archive) {
    const list = cards();
    for (const card of list) remember(card);
    const root = find(archive.root, detailSelector);
    const id = noteId(firstURL.pathname);
    if (root && id) {
      const note = noteInfo(root, list.find(c => c.id === id));
      remember(note);
      readItems(find(root, threadSelector) || root, note, 2500);
    }
    return { rows, posts: [...posts.values()] };
  }

  const onHidden = () => {
    if (document.hidden) halt('目标标签不再可见，本次已结束。');
  };
  document.addEventListener('visibilitychange', onHidden);

  try {
    progress('识别搜索结果或帖子详情');
    const expected=opts.expectedKeyword||job?.keyword;
    if (expected && (search!==expected || !/^\/search_result(?:_ai)?\/?$/.test(firstURL.pathname))) {
      halt('搜索页与指定关键词不匹配，未读取当前列表。');
    }
    const initialId = noteId(location.pathname);
    const initial = await until(
      () => activeDetail() || (!initialId && find(document, 'section.note-item,.feeds-container .note-item')),
      expected ? 12000 : 6000
    );
    const root = activeDetail();

    if (expected && (root || !listUnchanged())) {
      halt('搜索页面已发生变化，未读取其他内容。');
    } else if (initial && root) {
      const id = noteInfo(root, null).id;
      if (job?.listing && (job.partial === id || visited.has(id))) {
        if (!visited.has(id)) await collectNote(root, null);
        if (valid() && await closePreview(root)) {
          await wait(400);
          if (job.completed.length + 1 < opts.notes) halt('已补齐中断的帖子，请在原列表继续。');
        }
      } else {
        await collectNote(root, null);
      }
    } else if (!initial || initialId) {
      halt('未找到帖子内容。请打开小红书搜索结果、发现页或具体帖子，再运行。');
    } else {
      await runList();
    }
  } catch (error) {
    if (failedSave) throw error;
    halt('页面结构发生变化，本次已停止。' + clean(error.message, 100));
  } finally {
    document.removeEventListener('visibilitychange', onHidden);
  }

  if (reason) notices.add(reason);
  if (!opened && !reason && !run.stopped()) {
    notices.add('没有帖子符合当前条件。可留空标题和作者筛选后重试。');
  }
  if (unknownTime) {
    notices.add(unknownTime + ' 条评论的发布时间无法识别，已按时间筛选排除。');
  }
  if (!opts.preview && read && !rows.length) {
    notices.add('已读到评论，但没有命中当前筛选条件。');
  }
  if (!opts.preview && opened && !read && !notices.size) {
    notices.add('本次没有读取到文字评论。');
  }
  if (rows.length > sent && job) await save();

  return {
    rows,
    posts: [...posts.values()],
    opened,
    read,
    preview: opts.preview,
    source,
    taskState: { reason, blocked: restricted },
    notices: [...notices]
  };
}

function extract(data) {
  const rows = data.rows || [];
  return {
    rows,
    posts: data.posts || [],
    preview: !!data.preview,
    notices: data.notices || [],
    metrics: data.preview
      ? [['匹配帖子', rows.length]]
      : [
          ['帖子', data.opened || 0],
          ['已读评论', data.read || 0],
          ['符合条件', rows.length],
          ['其中回复', rows.filter(r => r['层级'] === '回复').length]
        ]
  };
}

export const xhsComments = {
  id: 'xhs-comments',
  name: '小红书帖子评论',
  site: '小红书 · 搜索 / 发现 / 帖子',
  version: '1.3.0',
  icon: 'chat',
  moduleURL: import.meta.url,
  origins: ['https://www.xiaohongshu.com/*'],
  searchScope: {
    origin: 'https://www.xiaohongshu.com',
    site: '小红书',
    urlFor(word,source) {
      const path = new URL(source||'/',this.origin).pathname.replace(/\/+$/,'');
      const url = new URL(path==='/search_result_ai'?path:'/search_result',this.origin);
      url.searchParams.set('keyword',word);
      return url;
    },
    isListing(url) {
      return url.origin===this.origin && /^\/search_result(?:_ai)?\/?$/.test(url.pathname);
    },
    isResult(value,title,word) {
      if (!value) return false;
      const url = new URL(value);
      const query = url.searchParams.get('keyword') || url.searchParams.get('query')
        || String(title||'').match(/^(.+?)\s*[-_]\s*小红书搜索/)?.[1];
      return this.isListing(url) && query===word;
    }
  },
  mergeSearch(result) {
    const posts = new Map(),rows = new Map();
    for (const post of result.posts) posts.set(post['帖子ID'],mergePost(posts.get(post['帖子ID']),post));
    for (const row of result.rows) {
      const key=JSON.stringify([row['帖子ID'],row['层级'],row['评论ID']||
        [row['作者'],row['正文'],row['主评论ID']||row['主评论正文']]]);
      const prior=rows.get(key);
      const terms=[prior?.['搜索词'],row['搜索词']].filter(Boolean).flatMap(s=>s.split('、'));
      rows.set(key,{...row,'搜索词':[...new Set(terms)].join('、')});
    }
    result.rows=[...rows.values()];
    result.posts=[...posts.values()];
    result.metrics=result.preview?[['匹配帖子',result.posts.length]]:[
      ['帖子',result.posts.length],['符合条件',result.rows.length],
      ['其中回复',result.rows.filter(r=>r['层级']==='回复').length]
    ];
  },
  description: '填写搜索词即主动站内搜索；留空采集当前页。点开帖子读取大图、正文与评论，支持导入本地 AI 文件夹。',
  hint: '搜索词留空时采集当前列表；填写后自动进入站内搜索结果，多个词依次执行。其余筛选留空即不限，多个词用逗号分隔。保持页面在前台，遇到登录或验证会停止。',
  taskSupport: 'keywords',
  resetBeforeRun: true,
  contextKey(value, title) {
    const u = new URL(value);
    return (
      u.pathname
      + '|'
      + (u.searchParams.get('keyword')
        || u.searchParams.get('query')
        || String(title).match(/^(.+?)\s*[-_]\s*小红书搜索/)?.[1]
        || '')
    );
  },
  pageHint(value, title) {
    const u = new URL(value);
    if (/^\/(?:explore|search_result(?:_ai)?|discovery\/item)\/[\w-]{6,}/.test(u.pathname)) {
      return '已打开帖子 · 仅采集本帖评论（填写搜索词则改为主动搜索）';
    }
    const keyword = u.searchParams.get('keyword')
      || u.searchParams.get('query')
      || String(title).match(/^(.+?)\s*[-_]\s*小红书搜索/)?.[1];
    return keyword
      ? '当前搜索「' + keyword.slice(0, 80) + '」· 按结果顺序选帖，或填搜索词换词'
      : '当前列表 · 填写搜索词可主动搜索，留空采集本页';
  },
  matches(value) {
    try {
      const u = new URL(value);
      return (
        u.origin === 'https://www.xiaohongshu.com'
        && /^\/(?:explore|search_result(?:_ai)?|discovery\/item|user\/profile)(?:\/|$)/.test(u.pathname)
      );
    } catch {
      return false;
    }
  },
  options: [
    {
      key: 'mode',
      label: '运行方式',
      type: 'select',
      default: 'comments',
      choices: [['comments', '帖子详情与评论'], ['preview', '仅预览匹配帖子']]
    },
    {
      key: 'searchWords',
      type: 'text',
      label: '站内搜索词 · 多个用逗号分隔',
      placeholder: '填写后自动搜索，留空采集当前页面',
      default: ''
    },
    {
      key: 'titleWords',
      type: 'text',
      label: '结果筛选 · 帖子标题包含（可选）',
      placeholder: '在搜索结果中再筛选，多个词用逗号隔开',
      default: ''
    },
    {
      key: 'noteAuthors',
      type: 'text',
      label: '帖子作者包含（可选）',
      placeholder: '留空不限作者',
      default: ''
    },
    {
      key: 'commentWords',
      type: 'text',
      label: '评论关键词（可选）',
      placeholder: '例如 求教程，多少钱，怎么做',
      default: ''
    },
    {
      key: 'matchField',
      type: 'select',
      label: '评论匹配字段',
      default: 'body',
      choices: [['body', '评论正文'], ['author', '评论作者'], ['both', '正文或作者']]
    },
    {
      key: 'age',
      type: 'select',
      label: '评论发布时间',
      default: 'all',
      choices: [['all', '不限'], ['today', '今天'], ['week', '近 7 个自然日'], ['month', '近 30 个自然日']]
    },
    { key: 'interval', type: 'text', label: '操作间隔（秒，2–120）', default: '3', numeric: true },
    { key: 'duration', type: 'text', label: '运行时长（秒，5–3600）', default: '180', numeric: true },
    { key: 'notes', type: 'text', label: '最多帖子数（1–50）', default: '5', numeric: true },
    { key: 'perNote', type: 'text', label: '每帖最多读取（1–500 条）', default: '80', numeric: true },
    { key: 'scroll', type: 'boolean', label: '自动滚动加载', default: true },
    { key: 'includeReplies', type: 'boolean', label: '包含已显示的回复', default: true },
    { key: 'expand', type: 'boolean', label: '自动展开更多回复', default: false }
  ],
  columns: ['层级', '作者', '正文', '点赞', '发布时间', '帖子标题'],
  filter: '层级',
  prepareOptions,
  collect,
  extract
};
