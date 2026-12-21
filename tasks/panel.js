import { inspectActiveTab } from '../projects/runner.js';
import { download, csv } from '../exporters/download.js';
import { mountFeed } from '../projects/notes/feed.js';
import {
  jobPosts,
  listJobs,
  states,
  createJob,
  records,
  splitKeywords
} from './store.js';
import {
  recoverJobs,
  runTask,
  deleteTask,
  currentTask,
  projectFor,
  requestStop
} from './engine.js';

const $ = id => document.getElementById(id);
const text = (id, value) => {
  $(id).textContent = String(value);
};
const time = at => new Date(at).toLocaleString('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

export const taskBusy = () => !!currentTask();

function rowSummary(row) {
  return [row['帖子标题'], row['作者'] || row['标题'], row['正文'] || row['内容']]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 220);
}

function showParams(job) {
  const project = projectFor(job.project);
  const lines = [job.source];
  for (const spec of project?.options || []) {
    const val = job.options[spec.key] ?? spec.default;
    const choice = spec.choices?.find(([v]) => v === val)?.[1];
    const label = choice || (typeof val === 'boolean' ? (val ? '是' : '否') : val);
    if (label) {
      lines.push(spec.label + '  ' + label);
    }
  }
  text('jobParams', lines.join('\n'));
}

export function setupTasks({ taskDraft, go, toast, status }) {
  let current = null;
  let preferred = '';
  let jobs = [];
  let draft = null;
  let seq = 0;

  const handle = fn => async () => {
    try {
      await fn();
    } catch (error) {
      toast(error.message);
    }
  };

  function hidePreview() {
    const out = $('jobPreview');
    out.hidden = true;
    out.release?.();
    out.shadowRoot?.replaceChildren();
    out.classList.remove('notes-view');
    out.replaceChildren();
    $('jobShow').textContent = current?.project === 'xhs-comments' ? '浏览帖子' : '预览';
  }

  function controls() {
    const running = taskBusy();
    const lockedIds = ['jobsRefresh', 'jobList', 'jobDelete', 'jobsNew', 'openCapture', 'openProjects'];
    for (const id of lockedIds) {
      $(id).disabled = running;
    }
    $('jobRun').hidden = running;
    $('jobRestart').hidden = running || !['paused', 'stopped', 'error'].includes(current?.status);
    $('jobPause').hidden = $('jobEnd').hidden = !running;
    $('jobRun').disabled = current?.status === 'running';
    for (const id of ['jobCSV', 'jobJSON']) {
      $(id).disabled = !current?.total;
    }
    $('jobShow').disabled = !current?.total && !current?.noteCount;

    const notes = current?.project === 'xhs-comments';
    $('jobShow').classList.toggle('notes-btn', notes);
    if ($('jobPreview').hidden) {
      $('jobShow').textContent = notes ? '浏览帖子' : '预览';
    }
    status();
  }

  function draw(job, phase = '') {
    current = job;
    $('jobEmpty').hidden = !!job;
    $('jobDetail').hidden = !job;
    controls();
    if (!job) return;

    const selectedOption = $('jobList').selectedOptions[0];
    if (selectedOption?.value === job.id) {
      selectedOption.textContent = job.name + ' · ' + states[job.status];
    }

    const multi = job.keywords.length > 0;
    const total = job.keywords.length || 1;
    text('jobProject', job.label + ' · 第 ' + job.cycle + ' 轮');
    text('jobState', states[job.status]);
    text('jobTitle', job.name);
    text('jobCount', job.total);
    text('jobAdded', job.added);
    text('jobDuplicates', job.duplicates);
    text('jobPosition', multi ? '关键词 ' + job.cursor + ' / ' + total + ' 已完成' : '当前网页');

    const checkpoint = job.project === 'web-lists'
      ? '滚动 ' + job.round + ' 轮'
      : job.completed.length + ' 帖已保存' + (job.partial ? ' · 帖内断点' : '');
    text('jobCheckpoint', job.status === 'done' ? '已保存' : checkpoint);

    $('jobBar').max = total;
    $('jobBar').value = job.cursor;
    $('jobKeys').hidden = !multi;
    $('jobKeys').replaceChildren(
      ...job.keywords.map((word, index) => {
        const span = document.createElement('span');
        span.textContent = (index < job.cursor ? '✓ ' : '') + word;
        if (index === job.cursor) span.className = 'current';
        return span;
      })
    );

    text('jobPhase', phase || job.log.at(-1)?.text || '');
    $('jobPhase').classList.toggle('warning', ['blocked', 'error'].includes(job.status));

    const runLabel = job.status === 'done'
      ? '增量更新'
      : job.status === 'ready'
        ? '开始任务'
        : job.status === 'blocked'
          ? '已处理，继续任务'
          : '继续任务';
    text('jobRun', runLabel);
    text(
      'jobHint',
      multi
        ? '每次运行会打开一个搜索标签。保持它在前台，并保持侧栏打开。'
        : '请在创建任务时的网页上运行，保留侧栏和当前标签。'
    );

    showParams(job);
    $('jobLog').replaceChildren(
      ...job.log.slice(-45).reverse().map(item => {
        const li = document.createElement('li');
        const clock = document.createElement('time');
        clock.textContent = time(item.time);
        li.append(clock, document.createTextNode(item.text));
        return li;
      })
    );
  }

  async function refresh() {
    if (taskBusy()) return;
    const ticket = ++seq;
    await recoverJobs();
    const data = await listJobs();
    if (ticket !== seq || taskBusy()) return;

    jobs = data;
    const selected = jobs.find(job => job.id === preferred) || jobs[0];
    preferred = selected?.id || '';
    $('jobList').replaceChildren(
      ...jobs.map(job => new Option(job.name + ' · ' + states[job.status], job.id))
    );
    $('jobList').value = preferred;
    hidePreview();
    draw(selected || null);
  }

  $('makeTask').onclick = handle(async () => {
    const { project, options, searchWords } = taskDraft();
    const tab = await inspectActiveTab();
    const ok = tab.status === 'ready' && project.matches(tab.fullUrl);
    draft = {
      project,
      options,
      source: ok ? tab.url : '',
      tab: ok ? tab.tabId : null,
      context: ok && project.contextKey ? project.contextKey(tab.fullUrl, tab.title) : ''
    };
    $('jobKeywordBox').hidden = project.taskSupport !== 'keywords';
    const summary = ok
      ? tab.title
      : searchWords.length
        ? '已带入 ' + searchWords.length + ' 个搜索词，保存后主动搜索。'
        : '请填写关键词，或先打开目标网页并授权。';
    text('jobDraft', project.name + ' · ' + summary);
    $('jobKeywords').value = searchWords.join('\n');
    $('jobName').value = project.name + ' ' + new Date().toLocaleDateString('zh-CN');
    $('jobError').hidden = true;
    $('newJobDialog').showModal();
    $('jobName').select();
  });

  $('jobCancel').onclick = () => $('newJobDialog').close();

  $('newJobForm').onsubmit = async event => {
    event.preventDefault();
    if (!draft || $('jobSave').disabled) return;
    $('jobSave').disabled = true;
    try {
      const keywords = draft.project.taskSupport === 'keywords'
        ? splitKeywords($('jobKeywords').value)
        : [];
      if (!keywords.length && !draft.source) {
        throw new Error('请先在目标网页点扩展图标，或填写站内搜索词。');
      }
      const options = { ...draft.options };
      // The queue is authoritative: clear run-entry keywords so they are not searched twice.
      if (draft.project.taskSupport === 'keywords') {
        options.searchWords = '';
      }
      const job = await createJob({
        ...draft,
        options,
        keywords,
        name: $('jobName').value
      });
      preferred = job.id;
      $('newJobDialog').close();
      go('tasks');
      window.scrollTo(0, 0);
    } catch (err) {
      text('jobError', err.message);
      $('jobError').hidden = false;
    } finally {
      $('jobSave').disabled = false;
    }
  };

  $('jobsRefresh').onclick = handle(refresh);

  $('jobsNew').onclick = () => {
    go('projects');
    if (!$('projectRunScreen').hidden) {
      $('backToProjects').click();
    }
    window.scrollTo(0, 0);
    toast('选择支持任务的项目，点「配置与查看 → 保存为任务」。');
  };

  $('jobList').onchange = () => {
    preferred = $('jobList').value;
    hidePreview();
    draw(jobs.find(job => job.id === preferred));
  };

  async function startJob(restart) {
    if (!current || taskBusy()) return;
    hidePreview();
    const id = current.id;
    try {
      const scope = current.keywords.length ? projectFor(current.project)?.searchScope || null : null;
      const work = runTask(id, draw, restart, scope);
      controls();
      await work;
    } finally {
      controls();
      await refresh();
    }
  }

  $('jobRun').onclick = handle(() => startJob(current?.status === 'done'));

  $('jobRestart').onclick = handle(async () => {
    if (confirm('保留历史结果，从头开始新一轮更新？本轮断点将重置。')) {
      await startJob(true);
    }
  });

  for (const [button, state] of [['jobPause', 'paused'], ['jobEnd', 'stopped']]) {
    $(button).onclick = handle(async () => {
      text('jobPhase', '正在保存进度…');
      await requestStop(state);
    });
  }

  $('jobRange').onchange = hidePreview;

  async function selectedRows() {
    const cycle = $('jobRange').value === 'new' ? current.cycle : 0;
    const data = await records(current.id, cycle);
    if (!data.length) throw new Error('当前范围还没有结果。');
    return data;
  }

  $('jobShow').onclick = handle(async () => {
    const out = $('jobPreview');
    if (!out.hidden) {
      hidePreview();
      return;
    }

    if (current.project === 'xhs-comments') {
      const job = current;
      const cycle = $('jobRange').value === 'new' ? job.cycle : 0;
      const rows = await records(job.id, cycle);
      const posts = await jobPosts(job.id, cycle, rows);
      if (current?.id !== job.id) return;
      if (!rows.length && !posts.length) {
        throw new Error('当前范围还没有结果。');
      }
      out.classList.add('notes-view');
      out.hidden = false;
      const host = document.createElement('div');
      out.replaceChildren(host);
      mountFeed(host, { posts, rows });
      out.release = () => host.release?.();
      $('jobShow').textContent = '收起帖子';
      out.scrollIntoView({ block: 'start' });
      return;
    }

    const data = await selectedRows();
    out.hidden = false;
    const label = document.createElement('small');
    label.textContent = '显示最近 ' + Math.min(20, data.length) + ' 条，共 ' + data.length + ' 条';
    out.replaceChildren(
      label,
      ...data.slice(-20).reverse().map(row => {
        const p = document.createElement('p');
        p.textContent = rowSummary(row);
        return p;
      })
    );
  });

  for (const format of ['CSV', 'JSON']) {
    $('job' + format).onclick = handle(async () => {
      const data = await selectedRows();
      const safeName = current.name.replace(/[\\/:*?"<>|]/g, '-');
      const filename = 'PageWeave-' + safeName + '-' + Date.now() + '.' + format.toLowerCase();
      if (format === 'JSON') {
        download(filename, JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
      } else {
        const keys = [...new Set(data.flatMap(row => Object.keys(row)))];
        const normalized = data.map(row => Object.fromEntries(keys.map(k => [k, row[k] ?? ''])));
        download(filename, csv(normalized), 'text/csv;charset=utf-8');
      }
    });
  }

  $('jobDelete').onclick = handle(async () => {
    if (!current || !confirm('删除「' + current.name + '」和其本地结果、进度及日志？此操作无法撤销。')) {
      return;
    }
    await deleteTask(current.id);
    await refresh();
  });

  window.addEventListener('pagehide', () => {
    if (taskBusy()) requestStop().catch(() => {});
  });

  return { refresh };
}
