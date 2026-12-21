import { recordingIndex } from './recording.js';
const actionTypes = new Set(['click','change','submit','scroll']);

export function graphFor(session) {
  const nodes = session.documents.map((doc, index) => ({
    id: doc.id, index: index + 1, segmentId: doc.segmentId || null, windowId: doc.windowId || null, track: doc.trackId || 'tab-1',
    folder: 'pages/' + String(index + 1).padStart(3,'0') + '/',
    title: doc.title, url: doc.url, startedAt: doc.startedAt, capturedAt: doc.capturedAt
  }));
  const edges = session.documents.filter(d => d.from).map(d => ({
    from: d.from, to: d.id, kind: d.transition || 'navigation'
  }));
  return { nodes, edges };
}

export function countsFor(session) {
  const counts = {};
  for (const page of session.documents) {
    for (const [type, count] of Object.entries(page.counts || {})) {
      counts[type] = (counts[type] || 0) + count;
    }
  }
  const actions = [...actionTypes].reduce((sum, type) => sum + (counts[type] || 0), 0);
  return { counts, actions, tabs: Object.keys(session.tracks || {}).length || 1,
    screenshots: session.documents.reduce((sum, d) => sum + (d.imageCount || 0), 0) };
}

export function actionPairs(events) {
  const actions = [];
  const byId = new Map();
  for (const [index, e] of events.entries()) {
    if (actionTypes.has(e.type)) {
      const action = { ...e, timelineIndex: index, mutationIndices: [] };
      actions.push(action);
      if (e.actionId) byId.set(e.actionId, action);
    } else if (e.type === 'result') {
      const action = byId.get(e.actionId);
      if (action) Object.assign(action, { after: e.after, endReason: e.reason, resultIndex: index });
    } else if (e.type === 'mutation') {
      byId.get(e.previousActionId)?.mutationIndices.push(index);
    }
  }
  return actions;
}

export class Report {
  constructor(session) {
    this.session = session;
    this.graph = graphFor(session);
    this.pages = [];
    this.index = [];
    this.images = [];
  }

  addPage(zip, folder, page, events, frames, history) {
    const actions = actionPairs(events);
    const screenshots = (page.screenshots || []).map(({ capturedAt, blob }) => {
      const file = folder + 'screenshots/' + capturedAt + '.jpg';
      this.images.push({ file, blob });
      return { capturedAt, file };
    });
    const frameFiles = new Map();
    for (const { actionId,capturedAt,blob } of frames) {
      const file = folder + 'keyframes/' + actionId + '.jpg';
      this.images.push({ file, blob });
      frameFiles.set(actionId,file);
      screenshots.push({ capturedAt, file, actionId });
    }
    for (const a of actions) {
      if (a.frame?.status === 'saved') a.frame.file = frameFiles.get(a.actionId);
    }
    const limitations = [...page.limits];
    if (history.skippedChanges) limitations.push('有高频变更超过缓冲上限');
    if (history.unmatchedChanges) limitations.push('末次结构快照之后仍有变化');
    if (!history.matchesLatest) limitations.push('历史重建与最终结构不一致');
    if (events.some(e => e.type === 'overflow')) limitations.push('事件已合并或丢弃');
    if (events.some(e => e.detailLimited)) limitations.push('超过本页局部结构记录上限');
    if (actions.some(e => e.before?.truncated || e.after?.truncated)) limitations.push('部分局部结构为节选');
    const pairs = actions.filter(a => a.before && a.after);
    const report = {
      id: page.id, folder, history, url: page.url, nodes: page.dom.count, controls: page.controls?.length ?? null,
      openRoots: page.openRoots?.length || 0, fragments: page.fragments?.length || 0,
      resources: page.assets.entries.length, events: events.length,
      actions: actions.length, pairedStates: pairs.length,
      pairedFragments: pairs.filter(a => a.before.html && a.after.html).length,
      mutations: events.filter(e => e.type === 'mutation').length, screenshots, limitations
    };
    this.pages.push(report);
    for (const [index, a] of actions.entries()) {
      this.index.push({ segmentId: a.segmentId, windowId: a.windowId, pageId: page.id, at: a.at, type: a.type, actionId: a.actionId,
        file: folder + 'actions.json', index, frame:a.frame, destination: a.destination || null,
        hasBefore: !!a.before, hasAfter: !!a.after, relatedChanges: a.mutationIndices.length });
    }
    zip.json(folder + 'actions.json', actions);
    zip.json(folder + 'screenshots.json', screenshots);
    return events.map(({ before, after, ...event }) => event);
  }

  async finish(zip) {
    for (const { file, blob } of this.images) zip.add(file, new Uint8Array(await blob.arrayBuffer()));
    this.index.sort((a,b) => a.at - b.at);
    for (const edge of this.graph.edges) {
      const to = this.graph.nodes.find(node => node.id === edge.to);
      // A nearby click is a candidate, never an assertion of causality.
      const click = this.index.findLast(a => a.pageId === edge.from && a.type === 'click' &&
        a.destination === to.url && to.startedAt >= a.at && to.startedAt - a.at <= 10000);
      if (click?.actionId) edge.possibleActionId = click.actionId;
    }
    const summary = {
      recordedAt: this.session.updatedAt, stillRecording: !!this.session.windowId, segments: this.session.segments?.length || 0,
      pages: this.pages.length, tabs: this.session.tracks ? Object.keys(this.session.tracks).length : 1,
      events: this.pages.reduce((sum,p) => sum + p.events, 0),
      actions: this.index.length, screenshots: this.images.length,
      domChanges:this.pages.reduce((sum,p) => sum+p.history.changes,0),
      skippedChanges:this.pages.reduce((sum,p) => sum+p.history.skippedChanges,0),
      keyframes:this.index.filter(a => a.frame?.status === 'saved').length,
      missedFrames:this.index.filter(a => a.frame?.status === 'missed').length,
      pairedStates: this.pages.reduce((sum,p) => sum + p.pairedStates, 0),
      transitions: this.graph.edges.length, eventLimitReached: !!this.session.logLimited
    };
    const notes = [];
    if (summary.stillRecording) notes.push('录制进行中，本次仅包含已提交的数据');
    if (!summary.actions) notes.push(this.session.segments?.length === 0 ? '仅采集页面，未开启行为录制' : '未观察到用户操作');
    if (this.session.missedFinal) notes.push('部分录制未返回最终快照');
    if (summary.actions > summary.pairedStates) notes.push('部分操作缺少前置或后置状态，请查看各页 actions.json');
    if (!summary.transitions) notes.push('未记录页面间跳转');
    if (!summary.screenshots) notes.push('未保存截图');
    if (summary.eventLimitReached) notes.push('已达到事件上限');
    if (summary.events !== this.session.eventCount) notes.push('事件索引和记录数不一致');
    for (const track of Object.values(this.session.tracks || {})) {
      if (!track.pageId) notes.push(track.id + ' 尚未取得页面快照');
      if (track.reason && !['手动停止','标签页已关闭'].includes(track.reason)) notes.push(track.id + ' · ' + track.reason);
    }
    zip.json('recordings.json', recordingIndex(this.session));
    if (summary.missedFrames) notes.push('存在未拍到的关键帧，原因见 actions/index.json');
    const gaps = (this.session.gaps || []).filter(g => !g.resolvedAt);
    const recovered = (this.session.gaps || []).filter(g => g.resolvedAt);
    if (gaps.length) notes.push('有未解决的录制缺口，请检查页面关系图');
    zip.json('coverage.json', { summary, notes, gaps, recovered, pages: this.pages });
    zip.json('page-graph.json', this.graph);
    zip.json('actions/index.json', this.index);
    zip.json('website.json', { origin: this.session.origin, startedAt: this.session.createdAt,
      tracks: Object.values(this.session.tracks || {}), graph: 'page-graph.json' });
  }
}