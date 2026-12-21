import {
  executeProject,
  inspectActiveTab,
  stopActiveProject,
  isProjectRunning,
  searchProjectTab
} from '../projects/runner.js';
import { catalog } from '../projects/catalog.js';
import {
  getJob,
  updateJob,
  listJobs,
  log,
  saveChunk,
  resetCursor,
  removeJob
} from './store.js';

const lock = 'PageWeave.taskRunner.v1';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let active = null;

export const currentTask = () => active?.id;

export function projectFor(id) {
  return catalog.find(project => project.id === id && project.taskSupport);
}

export async function recoverJobs() {
  await navigator.locks.request(lock, { ifAvailable: true }, async token => {
    if (!token) return;
    for (const job of await listJobs()) {
      if (job.status !== 'running') continue;
      await updateJob(job.id, item => {
        item.status = 'paused';
        delete item.lease;
        log(item, '上一次运行中断，保留最后成功写入的进度。点击继续恢复。');
      });
    }
  });
}

export async function deleteTask(id) {
  return navigator.locks.request(lock, { ifAvailable: true }, token => {
    if (!token) throw new Error('有任务正在运行，请先暂停。');
    return removeJob(id);
  });
}

export async function requestStop(kind = 'paused') {
  if (!active) return;
  active.cancel = kind;
  if (active.executing) {
    await stopActiveProject();
  }
}

function interrupt(text, status = 'paused') {
  const error = new Error(text);
  error.status = status;
  throw error;
}

function verifyActive(ctrl) {
  if (!ctrl.cancel) return;
  const message = ctrl.cancel === 'paused'
    ? '已暂停并保存进度。'
    : '已结束，保留已保存的结果。';
  interrupt(message, ctrl.cancel);
}

// Keyword navigation is shared with the plain run entry (runner.searchProjectTab).
// The task center only adds lease checks and pause/blocked classification.
async function search(ctrl, word, source) {
  const scope = ctrl.scope;
  if (!scope?.origin) interrupt('当前项目未声明站内搜索域名。', 'error');
  try {
    const nav = await searchProjectTab({
      scope,
      tabId: ctrl.tab,
      word,
      previous: ctrl.previous || '',
      source,
      verify: () => verifyActive(ctrl)
    });
    ctrl.tab = nav.tabId;
    ctrl.previous = nav.previous;
    return nav.tabId;
  } catch (err) {
    if (err.status) throw err;
    const note = String(err.message || err);
    if (/登录|授权|确认访问|验证/.test(note)) interrupt(note, 'blocked');
    if (/超时|不匹配/.test(note)) interrupt(note, 'error');
    throw err;
  }
}

async function sourceTab(job, project, ctrl) {
  if (job.keywords.length) {
    return search(ctrl, job.keywords[job.cursor], job.source);
  }
  const tab = await inspectActiveTab();
  if (!tab.fullUrl) {
    interrupt('请在原网页点击扩展图标授权，再继续任务。');
  }
  const contextChanged = project.contextKey && project.contextKey(tab.fullUrl, tab.title) !== job.context;
  if (tab.url !== job.source || contextChanged) {
    interrupt('当前网页和任务来源不一致。请切回创建任务时的页面或搜索结果。');
  }
  return tab.tabId;
}

async function runLocked(ctrl, job, project, report, restart) {
  const id = job.id;
  ctrl.scope = project.searchScope || null;
  const tag = crypto.randomUUID();

  const save = async fn => {
    job = await updateJob(id, item => {
      if (item.lease !== tag) interrupt('任务状态已变化。');
      fn(item);
    });
    report(job);
  };

  job = await updateJob(id, item => {
    if (restart) {
      resetCursor(item);
      item.cursor = 0;
      item.cycle++;
      item.added = 0;
      item.duplicates = 0;
    }
    item.lease = tag;
    item.status = 'running';
    const actionLabel = restart
      ? '开始增量更新'
      : item.updated === item.created
        ? '开始任务'
        : '从上次进度继续';
    log(item, actionLabel + ' · 第 ' + item.cycle + ' 轮');
  });
  report(job);

  try {
    const size = job.keywords.length || 1;
    while (job.cursor < size) {
      verifyActive(ctrl);
      const term = job.keywords[job.cursor];
      await save(item => {
        const message = term
          ? '搜索 ' + (item.cursor + 1) + '/' + size + ' · ' + term
          : '核对当前网页';
        log(item, message);
      });

      const expectedTab = await sourceTab(job, project, ctrl);
      verifyActive(ctrl);

      const onCheckpoint = async part => {
        if (part.groups) {
          const data = project.extract({
            title: part.title || job.label,
            url: job.source,
            groups: part.groups
          });
          part.rows = data.rows;
        }
        job = await saveChunk(id, tag, part);
        report(job);
      };

      ctrl.executing = true;
      // The task queue drives navigation itself; never let run-entry keywords double-search.
      const options = project.searchScope ? { ...job.options, searchWords: '' } : job.options;
      const isListing = job.keywords.length > 0 ||
        job.source.includes('/search_result') ||
        job.source.endsWith('/explore');
      const result = await executeProject(project, options, {
        expectedTab,
        cancelled: () => !!ctrl.cancel,
        onCheckpoint,
        task: {
          completed: job.completed,
          partial: job.partial,
          round: job.round,
          scrollTop: job.scrollTop,
          keyword: term,
          listing: isListing
        },
        onProgress: phase => report(job, phase)
      });
      ctrl.executing = false;

      if (project.taskSupport === 'scroll' && !job.options.autoScroll && result.rows?.length) {
        await onCheckpoint({ rows: result.rows });
      }
      verifyActive(ctrl);

      if (result.taskState?.blocked) {
        interrupt(result.taskState.reason || '需要登录或验证。', 'blocked');
      }
      if (result.stopped || result.taskState?.reason) {
        interrupt(result.taskState?.reason || '已结束本次读取。');
      }

      await save(item => {
        for (const notice of result.notices || []) {
          log(item, notice);
        }
        log(item, '完成 ' + (term || '当前页面') + ' · 累计 ' + item.total + ' 条');
        item.cursor++;
        resetCursor(item);
      });

      if (job.cursor < size) {
        const end = Date.now() + Number(job.options.interval || 3) * 1000;
        while (Date.now() < end) {
          verifyActive(ctrl);
          const remaining = Math.ceil((end - Date.now()) / 1000);
          report(job, '等待下一关键词 · ' + remaining + ' 秒');
          await delay(300);
        }
      }
    }

    await save(item => {
      item.status = 'done';
      delete item.lease;
      log(item, '任务完成，本轮新增 ' + item.added + ' 条，历史重复 ' + item.duplicates + ' 条。');
    });
  } catch (err) {
    const note = String(err.message || err)
      .replace(/https?:\/\/[^\s]+/g, '[网页地址]')
      .slice(0, 190);
    await save(item => {
      item.status = ctrl.cancel ||
        err.status ||
        (/登录|验证|权限|访问受限|授权/.test(note) ? 'blocked' : 'error');
      delete item.lease;
      log(item, note);
    });
  }
}

// Keep one keyword in flight. Never auto-resume a blocked or interrupted job.
export async function runTask(id, report, restart = false, grantScope = null) {
  if (active || isProjectRunning()) {
    throw new Error('已有项目正在执行。');
  }
  const ctrl = { id, tab: null, executing: false, cancel: null };
  active = ctrl;

  try {
    if (grantScope?.origin) {
      const granted = await chrome.permissions.request({ origins: [grantScope.origin + '/*'] });
      if (!granted) {
        throw new Error('多关键词搜索需要' + (grantScope.site || '目标网站') + '网站权限，未授权。');
      }
    }
    await navigator.locks.request(lock, { ifAvailable: true }, async token => {
      if (!token) throw new Error('另一个工作台正在运行任务。');
      const job = await getJob(id);
      if (!job) throw new Error('找不到任务。');
      const project = projectFor(job.project);
      if (!project) throw new Error('对应的项目尚未安装。');

      const invalidStatus = restart
        ? !['done', 'paused', 'stopped', 'error'].includes(job.status)
        : job.status === 'done';
      if (invalidStatus) throw new Error('任务状态已变化，请刷新。');

      const expectedScope = job.keywords.length ? project.searchScope : null;
      if (job.keywords.length && !expectedScope?.origin) {
        throw new Error('当前项目未配置站内搜索域名。');
      }
      if ((expectedScope?.origin || '') !== (grantScope?.origin || '')) {
        throw new Error('任务设置已变化，请刷新。');
      }

      verifyActive(ctrl);
      await runLocked(ctrl, job, project, report, restart);
    });
  } finally {
    active = null;
  }
}
