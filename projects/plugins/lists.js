// Runs in the target tab's isolated world. Keep self-contained.
async function collect(options = {}) {
  const { lists, automation } = globalThis.PageWeave;
  if (!options?.autoScroll || !automation) {
    return { groups: lists.discover() };
  }

  const maxRounds = Math.max(1, Math.min(Number(options?.maxRounds) || 8, 40));
  const merged = new Map();
  let totalRows = 0;
  let changed=[];
  const task=automation.task?.();
  const interruption=()=>{
    if (!task) return null;
    if (automation.blocked()) return {taskState:{blocked:true,reason:'页面出现验证或登录提示，已暂停。'}};
    if (document.hidden) return {taskState:{reason:'目标网页已离开前台，任务暂停。'}};
    return null;
  };

  function mergeSnapshot() {
    let added = 0;
    for (const group of lists.discover()) {
      if (!group?.rule || !Array.isArray(group.rows)) continue;
      const id = (group.rule.selector || '') + '|' + (group.rule.name || '');
      if (!merged.has(id)) {
        merged.set(id, { rule: group.rule, seen: new Set(), rows: [] });
      }
      const bucket = merged.get(id);
      const fresh=[];
      for (const row of group.rows) {
        if (bucket.rows.length >= 800) break;
        const sig = JSON.stringify(row);
        if (bucket.seen.has(sig)) continue;
        bucket.seen.add(sig);
        bucket.rows.push(row);
        if (task) fresh.push(row);
        totalRows++;
        added++;
      }
      if (fresh.length) changed.push({rule:group.rule,rows:fresh});
    }
    return added;
  }

  async function save(round) {
    if (!task) return;
    const scrollTop=(automation.findScrollContainer()||document.scrollingElement)?.scrollTop||0;
    await automation.persist({groups:changed,title:globalThis.PageWeave.dom.clean(document.title,200),round,scrollTop});
    changed=[];
  }
  if (task?.scrollTop) {
    const box=automation.findScrollContainer()||document.scrollingElement;
    if (box) box.scrollTop=task.scrollTop;
    await automation.sleep(500);
  }
  const initial=interruption();
  if (initial) return initial;
  mergeSnapshot();
  await save(task?.round||0);
  let idleRounds = 0;
  for (let round = (task?.round||0)+1; round <= maxRounds && (await automation.checkpoint()); round++) {
    automation.progress('正在滚动采集列表 · 第 ' + round + '/' + maxRounds + ' 轮（累计 ' + totalRows + ' 条）…');
    const step = await automation.scrollStep({ pause: 700 });
    const interrupted=interruption();
    if (interrupted) return interrupted;
    const added = mergeSnapshot();
    await save(round);
    if (!added && !step.moved) {
      if (++idleRounds >= 2) break;
    } else {
      idleRounds = added ? 0 : idleRounds + 1;
      if (idleRounds >= 3) break;
    }
  }

  return {
    groups: [...merged.values()].map(({ rule, rows }) => ({ rule, rows, total: rows.length }))
  };
}

export function extractLists(page) {
  const rows = [], groups = page.groups || [];
  let max = 0;
  for (const { rule, rows: items } of groups) {
    if (!rule || !Array.isArray(items)) continue;
    const label = String(rule.name || rule.category || '列表');
    for (const [index, item] of items.slice(0, 800).entries()) {
      if (!item || typeof item !== 'object') continue;
      const row = {
        '分组': label, '序号': index + 1, '标题': String(item['标题'] || ''), '内容': String(item['内容'] || ''),
        '链接': String(item['链接'] || ''), '图片': String(item['图片'] || ''), '列表Path': String(rule.selector || ''),
        '网页标题': page.title, '网页地址': page.url
      };
      const extra = Object.entries(item).filter(([k, v]) => !Object.hasOwn(row, k) && typeof v === 'string').slice(0, 12);
      for (const [i, [k, v]] of extra.entries()) row['补充字段 ' + (i + 1)] = k + ' · ' + v;
      max = Math.max(max, extra.length);
      rows.push(row);
    }
  }
  for (const row of rows) for (let i = 0; i < max; i++) row['补充字段 ' + (i + 1)] ??= '';
  return {
    rows,
    metrics: [
      ['已读取', rows.length],
      ['列表组', new Set(rows.map(r => r['分组'])).size],
      ['包含链接', rows.filter(r => r['链接']).length]
    ],
    notices: rows.length ? [] : ['当前页面未识别到重复列表，请确认卡片、表格或列表区域已加载。']
  };
}

export const lists = {
  moduleURL: import.meta.url,
  taskSupport:'scroll',id: 'web-lists',
  name: '网页列表提取',
  site: '通用 · 多站点',
  version: '1.2.0',
  icon: 'list',
  description: '自动识别页面中重复的卡片、列表与表格，支持自动向下滚动加载更多并合并去重。',
  hint: '适用于任意商品、文章、搜索结果等列表页，可按分组筛选后一键导出 CSV / JSON。',
  options: [
    { key: 'autoScroll', label: '自动向下滚动加载更多', type: 'boolean', default: false },
    {
      key: 'maxRounds', label: '最大滚动轮数', type: 'select', default: '8',
      choices: [['5', '5 轮'], ['8', '8 轮（推荐）'], ['15', '15 轮'], ['30', '30 轮']]
    }
  ],
  columns: ['分组', '序号', '内容', '链接'],
  filter: '分组',
  matches: () => true,
  collect,
  extract: extractLists
};
