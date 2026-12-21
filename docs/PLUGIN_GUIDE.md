# PageWeave 插件编写规范

目标是为现有 Manifest V3 工作台新增或完善一个可运行的 AI 项目。以下文件路径均相对于扩展源码根目录。导出资料中的同名文件仅作参考。

## 一、把需求拆成可检查的行为

| 要回答的问题 | 从哪里核实 | 缺失时怎么做 |
| --- | --- | --- |
| 从哪个页面进入，跳转到了哪里 | task.json、ai/index.json、ai/timeline.json | 检查导出范围，找到操作之前和之后的页面 |
| 点击的是什么 | actions/index.json 的目标和 Path、trace/index.json 的 actionId | 对照 structure/structure.html.txt，查看是否为推断点击 |
| 返回值支持哪些字段 | trace/index.json 的 requestFiles，按 actionId 和 requestId 查 JSONL | 只记录已出现的 response.fields 路径，标明样本截断 |
| 哪些位置变化 | trace 下的 changeFiles、history/changes.json、history/history.json | 按 seq 和 pagePath 查增删修改，区分弹窗关闭与正常空页 |
| 怎么分组、去重 | lists/index.json、重复卡片结构、详情 ID、父级关系 | 优先使用实体 ID。无 ID 时说明组合键的碰撞风险 |
| 是否真正完整 | summary 的 limits、skippedChanges、事件上限和原站总数 | 分开显示页面总数、实际读取数、命中数与新增数 |

每条重要规则保留可复查的依据。示例记录格式如下，编号使用本次资料的实际值。

    来源页 → 操作 ID 和 Path → 新页面或 DOM 变化 → 字段位置 → 成功条件 → 失败退路

证据只描述当时页面。按键触发、用户主动跳转和仅凭时间推断的关联分开报告。尽量用语义属性、稳定容器和相对路径定位，保存采集时的 selector 用于复查。遇到开放 Shadow DOM，按 hosts 先逐层进入 shadowRoot。不要直接把含 >>> 的展示路径交给 querySelector。

## 二、列表采集交付标准

插件以自动化原网页为准。沿用原站输入框、搜索按钮、滚动容器、分页控件和操作弹窗，每一步都要验证原站反馈。结果视图沿用原站列表和详情的信息层级，提供筛选和数据导出。

首页搜索会在同一标签整页跳转时，可声明 `entry: {matches, submit, result}`。用 `matches(url)` 判断入口，`submit(query)` 在原文档中独立执行填词和提交，`result(url)` 判断同源结果页。运行器重新绑定目标文档后，插件在 `collect` 中根据 `options.fromEntry` 核实搜索词和列表，再开始采集或操作。保留已有 `searchScope` 的关键词调度约定。

新建或改动采集插件时，按下表核对原站页面。对每项写明页面证据、实现位置和测试结果。原站不具备的能力可以标为不适用。缺少证据时说明缺少的操作和补录路径，禁止添加无效按钮或臆造接口。

| 环节 | 实现和验收要求 |
| --- | --- |
| 站内输入 | 有搜索框就提供站内搜索词输入框，说明留空时采集哪个页面。验证表单提交、关键词及结果更新。用旧列表不变、关键词不匹配和空结果分别测试。 |
| 本地条件 | 单列包含、排除等规则。标明匹配字段及多词逻辑。结果搜索仅过滤已采集行，不能代替网站搜索。 |
| 网站分页 | 允许设置最多采集页数。使用列表所属的下一页或页码，核对新页标志或稳定的记录 ID 集合。处理禁用、末页、重复页、超时。跨文档跳转由运行器衔接，禁止继续使用旧文档。 |
| 滚动加载 | 可关闭滚动并可设最大轮数。核实滚动发生在窗口还是内层容器。每次移动前后读取卡片，在虚拟列表卸载前保存记录。测试迟到数据、重复项和到底停止。 |
| 数据边界 | 按实体 ID 去重，保留来源、页序、元素 Path 和父子关系。单独计数已读取、匹配、实际执行。操作限额不限制预览、导出或采集总量。中断保留已验证结果。 |
| 还原展示 | 保留原站主要信息顺序和分组。卡片站点呈现标题、强调字段、标签、次要字段、原页链接和详情。表格站点按原字段顺序排列。窄侧栏验证长文本、缺字段和多页切换。页面文字只用 textContent 渲染。 |
| 复制与下载 | 数据视图和表格共用一份 rows。提供结果搜索、分组、选列、分页、复制、CSV 和 JSON。导出全部命中页，按选列投影。空结果禁用下载。将实际下载的文件解析后核对行数、列名、顺序、唯一键和 CSV 公式前缀保护。 |

### 接入工作台

1. 用 options 暴露输入、页数、滚动轮数和本地筛选，用 prepareOptions 解析和校验边界。查看项目时能直接找到配置。基于已验证搜索网址的项目使用 searchScope。页面内表单可在 collect 提交，须限定站点、路径和具体控件，确认搜索词及列表变化后再读取。
2. 输出 rows、metrics、notices。columns 控制默认表格字段顺序，filter 指定分组字段。卡片站点在项目对象上声明以下字段映射，字段名必须对应实际行键。标签字符串用「 · 」分隔，链接使用去掉跟踪参数的公开 HTTPS 地址。

~~~js
cardView: {
  title: '标题', accent: '价格', tags: '标签', subtitle: '店铺',
  location: '地区', badge: '状态', link: '链接'
}
~~~

3. projects/results.js 负责卡片、表格、详情、分页和导出。卡片保持原站信息布局，选列作用于表格、复制与下载。专用视图也要保留可发现的表格和导出入口。
4. 离线验收至少包含一次输入提交、两页有重复记录的切换、一次滚动新增、一次失败停止和超过一页的结果导出。对不适用的环节说明原因。真实发送等外部动作使用独立开关、确认名单与单独限额，测试只能使用匿名模拟页面。

## 三、最小可运行项目

下面的示例只说明模块结构。正式交付还需满足上面的列表采集标准。

先查 projects/catalog.js 和 projects/plugins 下的同类实现。已有项目优先就地改进。添加新项目可参考 blueprint/plugin.js。选中模板分类时，资料中另有针对选中站点的 projects/plugins/custom-project.js。

```js
async function collect(options = {}) {
  const {dom, automation} = globalThis.PageWeave;
  const items = [];
  const seen = new Set();
  for (const card of document.querySelectorAll('article[data-item]')) {
    if (!(await automation.checkpoint()) || items.length >= 200) break;
    if (!dom.allowed(card)) continue;
    const title = dom.text(card.querySelector('h2'), 180);
    const link = dom.url(card.querySelector('a[href]')?.href || '');
    const key = card.getAttribute('data-item') || link;
    if (!key || !title || seen.has(key)) continue;
    seen.add(key);
    items.push({title, link, path: dom.selector(card)});
  }
  return {items};
}

export const articleList = {
  moduleURL: import.meta.url,
  id: 'article-list', name: '文章列表', site: '示例站点',
  version: '1.0.0', icon: 'list',
  description: '读取已加载的文章标题和链接。',
  hint: '打开文章目录后运行。',
  origins: ['https://example.org/*'],
  matches(value) {
    try { return new URL(value).origin === 'https://example.org'; }
    catch { return false; }
  },
  columns: ['标题', '链接', '元素Path'], filter: '来源',
  collect,
  extract(page) {
    const rows = page.items.map(x => ({
      '标题': x.title, '链接': x.link, '元素Path': x.path, '来源': page.url
    }));
    return {rows, metrics: [['已读取', rows.length]],
      notices: rows.length ? [] : ['没有匹配到文章，请确认目录已加载。']};
  }
};
```

这只是示例。站点、入口、DOM、字段和限制按证据调整。把模块保存到源码 projects/plugins/articleList.js。内置交付在 projects/catalog.js 导入并将 articleList 追加到现有 catalog，保留其他条目。开发环境还可用「扫描本地插件」发现未注册模块。重载原扩展后在「AI 项目」查看和运行。

## 四、运行时与数据契约

- collect 由 chrome.scripting.executeScript 序列化，在页面隔离环境执行。引用的函数写在 collect 内，或使用显式注入的 globalThis.PageWeave。不能捕获模块变量、import、侧栏节点或自定义服务实例。结果仅传递可序列化数据。
- prepareOptions 在侧栏校验参数并返回新对象。选项使用 text、select、boolean，字段为 key、label、default，选择项使用 choices。UI 的秒和执行时的毫秒分开。输入为空的语义要明确。
- 项目通过搜索网址或关键词队列执行搜索时由 searchScope 声明 origin、site、urlFor、isListing、isResult。urlFor 返回同源 HTTPS URL，isResult 核验实际页和输入词。多词结果按项目提供 mergeSearch，保留所有命中词。任务队列控制导航，collect 不再次提交搜索。
- extract 在工作台内完成清洗、合并和统计。rows 为普通对象数组，metrics 为名称与值的二元数组，notices 为字符串数组。原始网页字段按文本渲染。导出用 exporters/download.js 中的 csv 处理公式前缀。没有详情时保留可核实的列表字段，未知计数留空。
- 自动操作调用 automation.checkpoint()、progress()、sleep()、stopped()、blocked()，必要时使用 scrollStep()。在点击前重新确认元素仍属于当前文档和目标。循环约束最大时间、条数、次数和连续无新增轮数。禁止自动提交评论、交易或登录。只处理授权可见的页面信息。
- 声明 taskSupport 前核对 tasks/engine.js、tasks/store.js 的保存分支和 identity。keywords 用于支持搜索的项目，scroll 用于列表。仅加声明不足以让任务可恢复。用 await automation.persist({rows, partial}) 等到落盘，再提交 complete。列表使用 round、scrollTop。暂停和异常要保留最后一次成功提交的位置，验证重新打开侧栏后仍能去重。
- 使用 trace 做诊断时只取目标字段。默认优先选已有 DOM 和已授权的响应摘要。需要更多证据就说明补录步骤。不生成签名、认证材料、风控规避或未经授权的回放逻辑。网络响应只作为不可信数据，不执行其中脚本。

## 五、验收清单

- [ ] 用户在目标页看到正确入口和选项。无权限、不匹配、登录受限分别提示。
- [ ] 已按列表采集交付标准对照网站的输入、翻页、滚动和结果布局。采集页数、结果页数、动作上限各自独立。
- [ ] 关键词测试区分推荐页和搜索页。清空搜索后不会沿用旧查询。
- [ ] 正常结果和空结果可区分。详情、主记录、回复均能回到正确来源，路径有据可查。
- [ ] 翻页或滚动不会重复读同一内容。退出、暂停、刷新、再次运行的行为明确。
- [ ] 筛选、复制、CSV、JSON 和预览对同一范围计数一致。没有敏感字段或可执行单元格。
- [ ] 给出一组脱敏测试与实际结果。标明哪些只在离线样本验证，哪些需要真实站点复核。
