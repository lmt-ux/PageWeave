// PageWeave 工作台「AI 项目」自动化插件模板
// 1. 将本文件保存为 projects/plugins/<project-id>.js
// 2. 在 projects/catalog.js 中导入并加入 catalog 数组，重新加载扩展即可在侧栏「AI 项目」直接运行
// 3. 按 PLUGIN_GUIDE.md 的列表采集交付标准核对站内表单、网站翻页、滚动容器及原站展示。
//    本模板的 scanDom 只演示基本读取。先验证搜索词与列表更新，每次换页和滚动后重新扫描去重。
//    采集数量与外部操作限额分别处理。用跨页匿名数据验证卡片、表格、复制和 CSV / JSON。

// collect 在目标网页隔离环境（Isolated World）中执行。
// 注意：chrome.scripting 会序列化此函数，请勿引用模块顶层变量，所需辅助逻辑写在函数内部。
// 运行时已自动注入 globalThis.PageWeave：{ dom, privacy, structure, lists, components, automation }
// 若导出的项目声明了 networkTap，运行时会同时在 MAIN 环境挂载只读 Fetch/XHR 旁路监听（无需开启 F12），
// 所有匹配的接口 JSON 响应会自动汇入 automation.tapped() / drainTapped()，并在结束时传入 extract(page.tappedResponses)。
async function collect(options = {}) {
  const { dom, automation } = globalThis.PageWeave;
  const domItems = [];
  const seenDom = new Set();

  function scanDom() {
    // TODO: 如需补充首屏已渲染 DOM 数据，按页面结构替换为目标选择器；纯接口收割模式可留空
    for (const card of document.querySelectorAll('article, [role="listitem"], tr')) {
      if (!dom.allowed(card)) continue;
      const title = dom.text(card.querySelector('h1,h2,h3,a'), 200);
      const link = dom.url(card.querySelector('a[href]')?.href || '');
      const summary = dom.text(card, 500);
      if (!title && !summary) continue;
      const signature = title + '|' + link;
      if (seenDom.has(signature) || domItems.length >= 1000) continue;
      seenDom.add(signature);
      domItems.push({ title, summary, link, path: dom.selector(card) });
    }
  }

  if (automation?.blocked?.()) {
    return {domItems,taskState:{blocked:true,reason:'页面要求登录或验证。'}};
  }
  scanDom();
  if (options?.autoScroll && automation) {
    const maxRounds = Math.max(1, Math.min(Number(options?.maxRounds) || 10, 60));
    let idle = 0;
    for (let round = 1; round <= maxRounds && (await automation.checkpoint()); round++) {
      if (automation.blocked?.() || document.hidden) break;
      const beforeDom = domItems.length;
      const beforeTap = automation.tapCount();
      automation.progress(
        '正在滚动触发加载 · 第 ' + round + '/' + maxRounds + ' 轮（DOM ' + beforeDom + ' 条 / 接口 ' + beforeTap + ' 批）…'
      );
      const step = await automation.scrollStep({ pause: 550 });
      await automation.waitForTap(beforeTap, { timeout: 1000, settle: 30 });
      scanDom();
      const progressed = domItems.length > beforeDom || automation.tapCount() > beforeTap;
      if (!progressed && !step.moved && ++idle >= 2) break;
      if (progressed) idle = 0;
    }
  }

  return { domItems };
}

// extract 在扩展工作台环境中运行，合并接口旁路 JSON（page.tappedResponses）与 DOM 数据，返回 { rows, metrics, notices }
export function extractCustom(page) {
  const rows = [];

  // 1. 优先从被动旁路监听捕获的原生接口 JSON（page.tappedResponses）提取完整结构化字段
  for (const pkt of page.tappedResponses || []) {
    const list = pkt?.data?.data?.list || pkt?.data?.items || [];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      rows.push({
        '序号': rows.length + 1,
        '标题': String(entry.title || entry.name || ''),
        '摘要': String(entry.desc || entry.summary || ''),
        '链接': String(entry.url || ''),
        '数据来源': '接口旁路',
        '元素Path': (pkt.pathname || '') + ' · JSON',
        '网页标题': page.title,
        '网页地址': page.url
      });
    }
  }

  // 2. 补充或回退至 DOM 提取结果
  for (const item of page.domItems || []) {
    rows.push({
      '序号': rows.length + 1,
      '标题': String(item.title || ''),
      '摘要': String(item.summary || ''),
      '链接': String(item.link || ''),
      '数据来源': '页面DOM',
      '元素Path': String(item.path || ''),
      '网页标题': page.title,
      '网页地址': page.url
    });
  }

  return {
    rows,
    metrics: [
      ['已提取', rows.length],
      ['接口批次', page.tapCount || 0],
      ['含链接', rows.filter(r => r['链接']).length]
    ],
    notices: rows.length ? [] : ['未匹配到目标记录，请核对页面区域或接口匹配路径。']
  };
}

export const customProject = {
  moduleURL: import.meta.url,
  id: 'custom-project',
  name: '自定义自动化项目',
  site: '__SITE_HOST__',
  version: '1.0.0',
  icon: 'bolt',
  origins: ['__SITE_ORIGIN__/*'],
  // 可选：声明需要被动旁路监听的接口路径（基于 trace/index.json 中的请求 path 填写；纯 DOM 提取可省略）
  // networkTap: {
  //   urlIncludes: ['/api/'],
  //   methods: ['GET', 'POST'],
  //   maxPackets: 300
  // },
  description: '请由 AI 根据导出的网页证据与接口关联样本填写说明与采集逻辑。',
  hint: '无需打开 F12，在目标页面点击运行插件即可，支持暂停、继续与结束。',
  options: [
    { key: 'autoScroll', label: '自动向下滚动触发加载', type: 'boolean', default: true },
    {
      key: 'maxRounds', label: '最大滚动轮数', type: 'select', default: '10',
      choices: [['5', '5 轮'], ['10', '10 轮'], ['25', '25 轮']]
    }
  ],
  columns: ['序号', '标题', '摘要', '链接'],
  // 原站使用卡片时按实际字段启用映射。更多字段见 PLUGIN_GUIDE.md。
  // cardView: {title:'标题', subtitle:'摘要', badge:'数据来源', link:'链接'},
  filter: '数据来源',
  matches(value) {
    try { return new URL(value).origin === '__SITE_ORIGIN__'; }
    catch { return false; }
  },
  collect,
  extract: extractCustom
};
