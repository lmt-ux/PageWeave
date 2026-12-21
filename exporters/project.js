import { writeNetwork } from './network.js';
import { writeHistory } from './history.js';
import { Report } from '../services/report.js';
import { AiPackage } from './ai.js';
import { Zip } from './zip.js';
import { download } from './download.js';

function prefix(session) {
  return 'PageWeave-' + new URL(session.origin).hostname + '-' +
    new Date(session.createdAt).toISOString().slice(0,19).replaceAll(':','');
}

export async function exportArchive(repository, session, options) {
  const archive = new Zip();
  let report, ai;
  archive.add('README.txt', [
    'PageWeave · 本地网页档案',
    '先看 ai/index.json。coverage.json 的 gaps 为未接入提醒，recovered 为后续已接入的记录。开放组件按 hosts 顺序逐层进入 shadowRoot。动态片段采样仅供定位。',
    'recordings.json 列出手动录制的各段与有效时长。仅获取页面快照时这里是空数组。',
    '请先查看 coverage.json 的记录范围和限制。page-graph.json 标注页面来源，actions/index.json 按时间索引各页 actions.json。',
    '操作前后保存局部状态，延迟变化或快速跳转可能没有完整的后置状态。截图含手动和可选的操作关键帧，均为可见区域，未经像素脱敏。',
    'session.json 记录访问顺序及每一页的上级页面 ID。每个 pages 子目录对应访问过的一页。',
    'history.json 索引各次快照，changes.json 索引 DOM 增量、路径和去重记录。DOM 是经过精简的渲染结构，路径省略查询值和片段。',
    '资源清单来自当前文档的浏览器性能记录，单页应用切换后可能包含之前路由的资源。',
    'previousActionId 表示时间上最近的操作，不代表已验证的因果关系。截断说明见 page.json 中的 limits。',
    '可见文字和路径仍可能含个人信息，分享前请检查。'
  ].join('\n'));
  await repository.exportSnapshot(session.id, current => {
    report = new Report(current);
    ai = new AiPackage(archive, current, options);
    archive.json('session.json', { format: 'PageWeave/5', ...current });
  }, (page, events, index, stream) => {
    const folder = report.graph.nodes[index].folder;
    const { dom, links, images, landmarks, assets, groups, collectedRows, versions, controls, screenshots, openRoots, fragments, ...metadata } = page;
    const { html, text, ...stats } = dom;
    archive.json(folder + 'page.json', { ...metadata, dom: stats });
    archive.add(folder + 'structure.html.txt', html);
    archive.add(folder + 'text.txt', text);
    for (const version of versions || []) {
      archive.add(folder + 'versions/' + version.capturedAt + '.html.txt', version.html);
    }
    archive.json(folder + 'quality.json', groups.map(g => ({
      group: g.rule.name, category: g.rule.category, matched: g.total, rows: g.rows.length, report: g.quality || null
    })));
    archive.json(folder + 'open-roots.json', openRoots || []);
    archive.json(folder + 'fragments.json', fragments || []);
    archive.json(folder + 'elements.json', landmarks);
    archive.json(folder + 'links.json', links);
    archive.json(folder + 'images.json', images);
    archive.json(folder + 'resources.json', assets);
    archive.json(folder + 'lists.json', groups);
    archive.json(folder + 'collected-rows.json', collectedRows || []);
    const { summary, frames } = writeHistory(archive, folder, page, stream, report.session.documents[index]);
    const network = stream.find(item => item.type === 'network');
    if (network) {
      summary.network = writeNetwork(archive,folder,network.rows,network.at);
      summary.requests = network.rows.length;
    }
    const timeline = report.addPage(archive, folder, page, events, frames, summary);
    archive.json(folder + 'timeline.json', timeline);
    ai.addPage(folder, page, timeline, summary);
  });
  await report.finish(archive);
  await ai.finish();
  download(prefix(session) + '-AI.zip', await archive.build());
}

export async function exportExtension(session, rule) {
  const zip = new Zip();
  const hostname = new URL(session.origin).hostname;
  zip.json('manifest.json', {
    manifest_version: 3,
    name: 'PageWeave · ' + hostname.slice(0, 55),
    version: '1.0.0',
    description: '点击读取当前页面中符合已保存规则的列表，导出 CSV 或 JSON。',
    permissions: ['activeTab', 'scripting'],
    action: { default_popup: 'popup.html', default_title: '读取此页列表' },
    icons: { 16: 'icons/16.png', 48: 'icons/48.png', 128: 'icons/128.png' }
  });
  zip.json('rule.json', { origin: session.origin, rule });
  for (const file of ['template/popup.html','template/popup.js','template/popup.css',
    'collectors/privacy.js','collectors/dom.js','collectors/quality.js','collectors/lists.js','exporters/download.js',
    'icons/16.png','icons/48.png','icons/128.png']) {
    const response = await fetch(chrome.runtime.getURL(file));
    if (!response.ok) throw new Error('缺少模板文件 ' + file);
    zip.add(file.replace('template/', ''), new Uint8Array(await response.arrayBuffer()));
  }
  zip.add('README.txt', '解压后在 Chrome 或 Edge 扩展管理页加载此目录。打开 ' + session.origin +
    ' 的同类列表页，点击插件图标提取。每次最多读取 500 行。改变结构后请更新 rule.json 或重新生成。');
  download('PageWeave-' + hostname + '-extension.zip', await zip.build());
}
