// Universal passive API response harvester for ALL websites.
// Combines MAIN-world read-only Fetch/XHR tap with automatic scroll (including
// inner virtualized containers), automatic "Next Page" clicking, or manual browsing.

async function collect(options = {}) {
  const { automation } = globalThis.PageWeave;
  if (!automation) return {};

  const mode = options?.driveMode || 'scroll';
  const maxRounds = Math.max(1, Math.min(Number(options?.maxRounds) || 12, 120));

  if (mode === 'manual') {
    let shown = -1;
    while (await automation.checkpoint()) {
      const count = automation.tapCount();
      if (count !== shown) {
        shown = count;
        automation.progress('手动浏览收割中（请在页面自由滚动、翻页或筛选）· 已捕获 ' + count + ' 批接口响应，完成后点「结束」');
      }
      await automation.sleep(350);
    }
    return {};
  }

  if (mode === 'paginate') {
    // Give any initial in-flight request a brief moment, then loop pagination.
    for (let round = 1; round <= maxRounds && (await automation.checkpoint()); round++) {
      const before = automation.tapCount();
      automation.progress('正在自动翻页收割接口 · 已捕获 ' + before + ' 批响应（第 ' + round + '/' + maxRounds + ' 页）…');
      const clicked = await automation.clickNextPage({ pause: 400 });
      if (!clicked) {
        automation.progress('未找到可点击的「下一页 / 加载更多」按钮，已完成翻页。');
        break;
      }
      await automation.waitForTap(before, { timeout: 2600, settle: 60 });
    }
    return {};
  }

  // Default: 'scroll' (automatically handles both window scroll and inner virtualized tables/lists)
  let idleRounds = 0;
  for (let round = 1; round <= maxRounds && (await automation.checkpoint()); round++) {
    const before = automation.tapCount();
    automation.progress('正在滚动收割接口数据 · 已捕获 ' + before + ' 批响应（第 ' + round + '/' + maxRounds + ' 轮）…');
    const step = await automation.scrollStep({ pause: 480, autoContainer: true });
    await automation.waitForTap(before, { timeout: 1400, settle: 45 });
    const after = automation.tapCount();
    if (after <= before && !step.moved) {
      if (++idleRounds >= 2) break;
    } else {
      idleRounds = after > before ? 0 : idleRounds + 1;
      if (idleRounds >= 3) break;
    }
  }
  return {};
}

const secretKey = /password|passwd|token|secret|authorization|cookie|session|credential|signature|api[_-]?key|private[_-]?key|csrf|xsrf|jwt/i;
const idCandidates = ['id', '_id', 'uid', 'item_id', 'itemId', 'order_id', 'orderId', 'sku_id', 'skuId', 'doc_id', 'rpid_str', 'rpid', 'note_id', 'noteId', 'aweme_id', 'uuid', 'code'];
const titleCandidates = ['title', 'name', 'subject', 'label', 'uname', 'username', 'nickname', 'author', 'product_name', 'productName', 'goods_name'];
const summaryCandidates = ['content', 'message', 'desc', 'description', 'summary', 'text', 'body', 'remark', 'address', 'category', 'url', 'link'];
const metricCandidates = ['price', 'amount', 'total', 'count', 'like', 'likes', 'status', 'state', 'created_at', 'createdAt', 'create_time', 'ctime', 'time', 'date', 'updated_at'];

function cleanText(val, max = 4000) {
  return String(val ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function discoverObjectArrays(root) {
  const found = [];
  let visited = 0;

  function walk(value, jsonPath, depth) {
    if (++visited > 300 || depth > 6 || value == null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      if (!value.length) return;
      const objects = value.filter(isPlainObject);
      if (objects.length && objects.length >= value.length * 0.6) {
        // Unwrap GraphQL Relay edges: [{ node: {...} }]
        const relay = objects.every(o => isPlainObject(o.node) && Object.keys(o).length <= 4);
        const rows = relay ? objects.map(o => o.node) : objects;
        const sampleKeys = new Set(rows.slice(0, 5).flatMap(o => Object.keys(o)));
        if (sampleKeys.size >= 1) {
          found.push({ path: relay ? jsonPath + '[].node' : jsonPath, rows });
          return;
        }
      }
      for (let i = 0; i < Math.min(value.length, 5); i++) {
        walk(value[i], jsonPath + '[' + i + ']', depth + 1);
      }
      return;
    }
    for (const [k, v] of Object.entries(value)) {
      if (secretKey.test(k)) continue;
      const nextPath = /^[A-Za-z_$][\w$]*$/.test(k) ? jsonPath + '.' + k : jsonPath + '[' + JSON.stringify(k) + ']';
      walk(v, nextPath, depth + 1);
    }
  }

  walk(root, '$', 0);
  return found;
}

function flattenRecord(obj) {
  const flat = {};
  let count = 0;

  function put(prefix, val, depth) {
    if (count >= 64 || val === undefined || val === null) return;
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      const str = cleanText(val);
      if (str !== '') {
        flat[prefix] = str;
        count++;
      }
      return;
    }
    if (Array.isArray(val)) {
      if (!val.length) return;
      if (val.every(x => x == null || ['string', 'number', 'boolean'].includes(typeof x))) {
        const joined = val.filter(x => x != null).slice(0, 15).map(x => cleanText(x, 300)).join(' | ');
        if (joined) { flat[prefix] = joined; count++; }
      } else if (depth < 1 && isPlainObject(val[0])) {
        flat[prefix] = '[' + val.length + ' 项]';
        count++;
      }
      return;
    }
    if (isPlainObject(val) && depth < 2) {
      for (const [k, v] of Object.entries(val)) {
        if (secretKey.test(k)) continue;
        put(prefix ? prefix + '.' + k : k, v, depth + 1);
      }
    }
  }

  put('', obj, 0);
  return flat;
}

function pickField(flat, candidates) {
  const keys = Object.keys(flat);
  for (const c of candidates) {
    if (flat[c]) return flat[c];
    const nested = keys.find(k => k.toLowerCase() === c.toLowerCase() || k.toLowerCase().endsWith('.' + c.toLowerCase()));
    if (nested && flat[nested]) return flat[nested];
  }
  return '';
}

export function extractApiStream(page) {
  const packets = page.tappedResponses || [];
  const rows = [];
  const seenByGroup = new Map();

  for (const pkt of packets) {
    const arrays = discoverObjectArrays(pkt?.data);
    const opTag = pkt.operation ? ' (' + pkt.operation + ')' : '';
    const baseEndpoint = (pkt.method || 'GET') + ' ' + (pkt.pathname || pkt.url || '/');

    for (const { path, rows: items } of arrays) {
      const groupName = baseEndpoint + opTag + ' · ' + path;
      if (!seenByGroup.has(groupName)) seenByGroup.set(groupName, new Set());
      const seen = seenByGroup.get(groupName);

      for (const rawItem of items) {
        if (rows.length >= 5000) break;
        const flat = flattenRecord(rawItem);
        const flatKeys = Object.keys(flat);
        if (!flatKeys.length) continue;

        const primaryId = pickField(flat, idCandidates);
        const dedupKey = primaryId ? 'id:' + primaryId : 'hash:' + JSON.stringify(flat).slice(0, 600);
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        const title = pickField(flat, titleCandidates) || flat[flatKeys[0]] || '';
        const summary = pickField(flat, summaryCandidates) ||
          flatKeys.slice(0, 4).map(k => k + ': ' + flat[k]).join(' · ').slice(0, 300);
        const metric = pickField(flat, metricCandidates);

        const row = {
          '接口分组': groupName,
          '主键ID': primaryId,
          '标题/名称': title,
          '内容摘要': summary,
          '状态/数值': metric,
          '接口Path': (pkt.url || pkt.pathname || '') + ' ' + path
        };
        for (const [k, v] of Object.entries(flat)) {
          const col = Object.hasOwn(row, k) ? '字段.' + k : k;
          row[col] = v;
        }
        rows.push(row);
      }
    }
  }

  const endpointCount = new Set(rows.map(r => r['接口分组'])).size;
  const notices = [];
  if (!packets.length) {
    notices.push('本次运行期间尚未捕获到新的 JSON 接口响应。若数据在页面打开时已静态渲染，请尝试翻页/滚动触发新请求，或改用「网页列表提取」。');
  } else if (!rows.length) {
    notices.push('已捕获 ' + packets.length + ' 批接口响应，但其中未发现列表数组结构。');
  }

  return {
    rows,
    metrics: [
      ['去重记录', rows.length],
      ['接口列表组', endpointCount],
      ['捕获响应批', packets.length]
    ],
    notices
  };
}

export const apiStream = {
  moduleURL: import.meta.url,
  id: 'universal-api-tap',
  name: '通用接口与虚拟列表采集',
  site: '通用 · 全部网站',
  version: '1.0.0',
  icon: 'bolt',
  networkTap: {
    all: true,
    methods: ['GET', 'POST'],
    allowJsonp: true,
    maxPackets: 500
  },
  description: '适用于任意网站的虚拟列表、动态加密签名接口与后台分页表。主环境只读旁路收割原生 Fetch/XHR 返回的 JSON 数组并自动跨页去重。',
  hint: '无需开 F12。可自动滚动（含内层虚拟表格）、自动点下一页，或选「手动浏览」在网页自由操作后点结束导出。按「接口分组」筛选即可导出纯净单表 CSV / JSON。',
  options: [
    {
      key: 'driveMode', label: '触发方式', type: 'select', default: 'scroll',
      choices: [
        ['scroll', '自动滚动（含内层虚拟列表）'],
        ['paginate', '自动点击「下一页 / 加载更多」'],
        ['manual', '手动操作网页（后台静默收割）']
      ]
    },
    {
      key: 'maxRounds', label: '最大自动轮数', type: 'select', default: '12',
      choices: [['5', '5 轮'], ['12', '12 轮（推荐）'], ['30', '30 轮'], ['80', '80 轮']]
    },
    {
      key: 'urlKeyword', label: '接口路径过滤（可选）', type: 'text', default: '',
      placeholder: '留空收割全部列表接口，或填如 /api/orders'
    }
  ],
  columns: ['接口分组', '主键ID', '标题/名称', '内容摘要', '状态/数值'],
  filter: '接口分组',
  matches: () => true,
  collect,
  extract: extractApiStream
};
