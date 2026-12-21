import { organize } from './model.js';
import { el, button, icon, stat, picture, avatar, fallback, nameFor } from './ui.js';
import { openDetail } from './detail.js';
import { csv, download } from '../../exporters/download.js';

function openWide(data) {
  // Only the new extension tab has the random channel name. No snapshot is put in a URL or in storage.
  const key = crypto.randomUUID();
  const bus = new BroadcastChannel('notes-' + key);
  const timer = setTimeout(() => bus.close(), 30000);
  bus.onmessage = e => {
    if (e.data !== 'ready') return;
    bus.postMessage(data);
    clearTimeout(timer);
    bus.close();
  };
  chrome.tabs.create({ url: chrome.runtime.getURL('projects/notes/viewer.html#' + key) });
}

function exportsMenu(getItems) {
  const menu = el('details', 'exports');
  const title = el('summary');
  title.append(icon('download'), document.createTextNode('导出'), icon('down'));
  const list = el('div', 'dropdown');

  const options = [
    ['帖子详情 CSV', 'posts'],
    ['帖子评论 CSV', 'comments'],
    ['帖子与评论 JSON', 'all']
  ];

  for (const [label, key] of options) {
    list.append(button('', label, () => {
      const items = getItems();
      const file = 'PageWeave-小红书-' + Date.now();
      if (key === 'all') {
        const payload = JSON.stringify(items.map(i => ({ 帖子: i.post, 评论: i.comments })), null, 2);
        download(file + '.json', payload, 'application/json;charset=utf-8');
      } else {
        const rows = key === 'posts'
          ? items.map(i => i.post)
          : items.flatMap(i => i.comments);
        download(file + '-' + key + '.csv', csv(rows), 'text/csv;charset=utf-8');
      }
      menu.open = false;
    }));
  }

  menu.ontoggle = () => {
    const items = getItems();
    list.children[0].disabled = list.children[2].disabled = !items.length;
    list.children[1].disabled = !items.some(i => i.comments.length);
  };
  menu.onfocusout = e => {
    if (!menu.contains(e.relatedTarget)) menu.open = false;
  };
  menu.append(title, list);
  return menu;
}

function renderCard(item, index, open) {
  const p = item.post;
  const title = nameFor(p);
  const card = button('card', title || p['帖子作者'] || '打开帖子', open, '', true);
  card.removeAttribute('title');

  const media = el('div', 'cover');
  const ratio = Number(p['宽高比']);
  media.style.aspectRatio = ratio
    ? Math.min(1.65, Math.max(0.67, ratio))
    : p['类型'] === '视频'
      ? 0.78
      : [0.78, 1, 0.75, 0.86, 1.1][index % 5];

  const placeholder = fallback(p, index, p['封面'] ? '封面加载中' : '暂无封面');
  media.append(placeholder);

  if (p['封面']) {
    const img = picture(p['封面'], title || '帖子封面', () => {
      placeholder.lastChild.textContent = '封面暂不可用';
    });
    img.addEventListener('load', () => {
      if (img.naturalHeight) {
        media.style.aspectRatio = Math.min(1.65, Math.max(0.67, img.naturalWidth / img.naturalHeight));
      }
    });
    media.append(img);
  }

  if (p['类型'] === '视频' || p['图片列表']?.includes('\n')) {
    const badge = el('span', 'play');
    badge.append(icon(p['类型'] === '视频' ? 'play' : 'stack'));
    media.append(badge);
  }

  if (item.comments.length) {
    const badge = stat('chat', String(item.comments.length));
    badge.classList.add('count');
    badge.title = '已采集的评论与回复';
    media.append(badge);
  } else if (p['详情Path']) {
    media.append(el('span', 'count', '有详情'));
  }

  const foot = el('div', 'cardfoot');
  if (title) foot.append(el('strong', 'title', title));
  const bottom = el('div', 'bottom');
  bottom.append(
    avatar(p['帖子作者'], p['作者头像']),
    el('span', 'author', p['帖子作者'] || '作者未采集'),
    stat('heart', p['点赞'] || '赞')
  );
  foot.append(bottom);
  card.append(media, foot);
  return card;
}

export function mountFeed(target, data, { wide = false, table } = {}) {
  const list = organize(data);
  const rank = i => (i.post['采集状态'] === '已读详情' ? 2 : i.post['详情Path'] ? 1 : 0);
  if (data.imported) list.sort((a, b) => rank(b) - rank(a));

  const root = target.shadowRoot || target.attachShadow({ mode: 'open' });
  const css = el('link');
  css.rel = 'stylesheet';
  css.href = chrome.runtime.getURL('projects/notes/notes.css');

  const box = el('div', wide ? 'app wide' : 'app compact');
  const head = el('div', 'head');
  const brand = el('div', 'brand');
  brand.append(el('span', 'mark', '小红书'), el('b', '', '帖子列表'));

  const search = el('label', 'search');
  const input = el('input');
  input.type = 'search';
  input.placeholder = '搜索帖子、作者或评论';
  input.setAttribute('aria-label', input.placeholder);
  search.append(icon('search'), input);

  const tools = el('div', 'tools');
  let filtered = list;
  let filter = 0;
  let shown = 36;
  if (table) tools.append(button('tool', '表格', table, 'table'));
  if (!wide) tools.append(button('tool', '大屏查看', () => openWide(data), 'pop'));
  tools.append(exportsMenu(() => filtered));
  head.append(brand, search, tools);

  const chips = el('div', 'chips');
  const stats = el('div', 'totals');
  const keyword = el('select', 'keyword');
  keyword.setAttribute('aria-label', '按搜索来源筛选');
  const terms = new Set(list.flatMap(i => (i.post['搜索词'] || '').split('、').filter(Boolean)));
  keyword.append(new Option('全部来源', ''));
  for (const word of terms) keyword.append(new Option(word, 'term:' + word));
  if (list.some(i => !i.post['搜索词'])) keyword.append(new Option('无搜索词', 'other'));
  keyword.hidden = keyword.options.length < 3;
  keyword.onchange = () => refresh();

  const grid = el('div', 'feed');
  const filters = [
    ['全部', () => true],
    ['有详情', i => !!i.post['详情Path']],
    ['有评论', i => !!i.comments.length],
    ['图文', i => i.post['类型'] === '图文'],
    ['视频', i => i.post['类型'] === '视频']
  ];
  filters.forEach(([label, test], i) => {
    const b = button('chip', label, () => {
      filter = i;
      refresh();
    });
    b.disabled = !list.some(test);
    chips.append(b);
  });

  const next = button('load', '查看更多帖子', () => {
    shown += 36;
    render();
  }, 'down');
  const empty = el('p', 'no-data', '没有匹配的帖子');
  const wrap = el('div', 'inner');
  const filterbar = el('div', 'filterbar');
  filterbar.append(chips, keyword);
  wrap.append(filterbar, stats, grid, empty, next);
  box.append(head, wrap);
  root.replaceChildren(css, box);

  let columns = 0;
  const columnCount = () => Math.max(
    2,
    Math.min(6, Math.floor((Math.min(1660, target.clientWidth) + 10) / (wide ? 250 : 184)))
  );

  function render() {
    columns = columnCount();
    grid.style.setProperty('--columns', columns);
    const buckets = Array.from({ length: columns }, () => el('div', 'column'));
    filtered.slice(0, shown).forEach((item, n) => {
      buckets[n % columns].append(renderCard(item, n, () => openDetail(box, filtered, n)));
    });
    grid.replaceChildren(...buckets);
    empty.hidden = !!filtered.length;
    next.hidden = shown >= filtered.length;
  }

  function refresh() {
    const word = input.value.trim().toLowerCase();
    filtered = list.filter(item => {
      const source = keyword.value;
      const itemTerms = item.post['搜索词'] || '';
      if (source === 'other' && itemTerms) return false;
      if (source.startsWith('term:') && !itemTerms.split('、').includes(source.slice(5))) return false;
      if (!filters[filter][1](item)) return false;
      if (!word) return true;
      const postFields = ['帖子标题', '帖子正文', '帖子作者', '话题', '搜索词'];
      const matchesPost = postFields.some(k => item.post[k]?.toLowerCase().includes(word));
      const matchesComment = item.comments.some(c =>
        [c['作者'], c['正文']].some(s => s?.toLowerCase().includes(word))
      );
      return matchesPost || matchesComment;
    });

    for (const [i, b] of [...chips.children].entries()) {
      b.setAttribute('aria-pressed', String(i === filter));
    }

    const total = filtered.reduce((n, i) => n + i.comments.length, 0);
    const detailCount = filtered.filter(i => i.post['详情Path']).length;
    const partialSuffix = filtered.some(i => i.post['采集状态'] === '历史片段') ? ' · 含历史片段' : '';
    stats.textContent = `${filtered.length} 篇帖子 · ${detailCount} 篇详情 · ${total} 条已采评论${partialSuffix}`;
    shown = 36;
    render();
  }

  input.oninput = refresh;
  refresh();

  const observer = new ResizeObserver(() => {
    const count = columnCount();
    if (target.clientWidth && count !== columns) render();
  });
  observer.observe(target);
  target.release?.();
  target.release = () => observer.disconnect();
}
