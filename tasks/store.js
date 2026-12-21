import { mergePost } from '../projects/notes/model.js';

// Tasks are independent of recording archives. Row writes and their cursor commit together.
const req = r => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});

let opening;

function db() {
  if (!opening) {
    const r = indexedDB.open('PageWeaveTasks', 2);
    r.onblocked = () => console.warn('请关闭旧版 PageWeave 侧栏以完成数据升级。');
    r.onupgradeneeded = event => {
      const notes = r.result.createObjectStore('notes', { keyPath: ['job', 'id'] });
      notes.createIndex('job', 'job');
      if (event.oldVersion >= 1) return;

      r.result.createObjectStore('jobs', { keyPath: 'id' });
      const rows = r.result.createObjectStore('rows', { keyPath: ['job', 'identity'] });
      rows.createIndex('job', 'job');
      rows.createIndex('order', ['job', 'ordinal'], { unique: true });
    };
    opening = req(r)
      .then(conn => {
        conn.onversionchange = () => {
          conn.close();
          opening = null;
        };
        return conn;
      })
      .catch(error => {
        opening = null;
        throw error;
      });
  }
  return opening;
}

async function transact(write, fn) {
  const conn = await db();
  const tx = conn.transaction(['jobs', 'rows', 'notes'], write ? 'readwrite' : 'readonly');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('任务保存失败，请检查磁盘空间。'));
  });

  try {
    const value = await fn(
      tx.objectStore('jobs'),
      tx.objectStore('rows'),
      tx.objectStore('notes')
    );
    await done;
    return value;
  } catch (error) {
    try {
      tx.abort();
    } catch {
      /* Transaction may already be aborted. */
    }
    await done.catch(() => {});
    throw error;
  }
}

export function log(job, text) {
  job.log.push({
    time: Date.now(),
    text: String(text).slice(0, 230)
  });
  if (job.log.length > 150) {
    job.log.splice(0, job.log.length - 150);
  }
}

export function splitKeywords(value) {
  const clean = String(value || '')
    .split(/[\n,，;；]+/)
    .map(item => item.trim())
    .filter(Boolean);
  const entries = [...new Set(clean)];
  if (entries.length > 20 || entries.some(item => item.length > 80)) {
    throw new Error('最多 20 个关键词，每个不超过 80 字。');
  }
  return entries;
}

export function identity(project, row) {
  if (project === 'xhs-comments') {
    const post = row['帖子ID'] || row['帖子链接'];
    const fallback = row['层级'] === '帖子'
      ? 'card'
      : [row['作者'], row['正文'], row['主评论ID'] || row['主评论正文'] || ''];
    return JSON.stringify([post, row['层级'], row['评论ID'] || fallback]);
  }
  if (project === 'web-lists') {
    return JSON.stringify([row['网页地址'], row['分组'], row['链接'], row['标题'] || row['内容']]);
  }
  if (row['评论ID']) {
    return JSON.stringify([row['网页地址'], row['评论ID']]);
  }
  const normalized = Object.keys(row)
    .sort()
    .filter(key => !['序号', '采集时间'].includes(key))
    .map(key => [key, row[key]]);
  return JSON.stringify(normalized);
}

export async function createJob({ name, project, keywords, options, source, context }) {
  const at = Date.now();
  const job = {
    id: crypto.randomUUID(),
    name: name.trim().slice(0, 64) || project.name,
    project: project.id,
    label: project.name,
    version: project.version,
    source,
    context,
    keywords,
    options,
    created: at,
    updated: at,
    status: 'ready',
    cycle: 1,
    cursor: 0,
    completed: [],
    partial: '',
    round: 0,
    total: 0,
    added: 0,
    duplicates: 0,
    log: []
  };
  log(job, keywords.length ? '已创建，排队 ' + keywords.length + ' 个搜索词。' : '已创建，使用当前页面。');
  await transact(true, jobs => req(jobs.add(job)));
  return job;
}

export function listJobs() {
  return transact(false, async jobs => {
    const all = await req(jobs.getAll());
    return all.sort((a, b) => b.updated - a.updated);
  });
}

export function getJob(id) {
  return transact(false, jobs => req(jobs.get(id)));
}

export function records(id, cycle = 0) {
  return transact(false, async (_, rows) => {
    const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
    const values = await req(rows.index('order').getAll(range));
    return values
      .filter(record => !cycle || record.firstCycle === cycle)
      .map(record => record.value);
  });
}

export function jobPosts(id, cycle = 0, comments = []) {
  return transact(false, async (_, rows, notes) => {
    const values = await req(notes.index('job').getAll(id));
    const selected = new Set(comments.map(comment => comment['帖子ID']));
    return values
      .filter(item => !cycle || item.firstCycle === cycle || selected.has(item.id))
      .sort((a, b) => a.ordinal - b.ordinal)
      .map(item => item.post);
  });
}

export function removeJob(id) {
  return transact(true, async (jobs, rows, notes) => {
    for (const key of await req(notes.index('job').getAllKeys(id))) {
      notes.delete(key);
    }
    const keys = await req(rows.index('job').getAllKeys(id));
    for (const key of keys) {
      rows.delete(key);
    }
    jobs.delete(id);
  });
}

export function updateJob(id, fn) {
  return transact(true, async (jobs, rows, notes) => {
    const job = await req(jobs.get(id));
    if (!job) throw new Error('任务已移除。');
    await fn(job, rows, notes);
    job.updated = Date.now();
    await req(jobs.put(job));
    return job;
  });
}

export function saveChunk(id, lease, part) {
  return updateJob(id, async (job, store, notes) => {
    if (job.lease !== lease || job.status !== 'running') {
      throw new Error('任务执行权已失效。');
    }

    if (job.project === 'xhs-comments') {
      for (const post of part.posts || []) {
        const key = post['帖子ID'];
        if (!key) continue;
        const prior = await req(notes.get([id, key]));
        if (!prior) {
          job.noteCount = (job.noteCount || 0) + 1;
        }
        const value = mergePost(prior?.post, {
          ...post,
          '搜索词': job.keywords[job.cursor] || post['搜索词']
        });
        notes.put({
          job: id,
          id: key,
          post: value,
          ordinal: prior?.ordinal || job.noteCount,
          firstCycle: prior?.firstCycle || job.cycle
        });
      }
    }

    const input = part.rows || [];
    for (const value of input) {
      const key = identity(job.project, value);
      const prev = await req(store.get([id, key]));
      if (prev) {
        job.duplicates++;
      } else {
        job.total++;
        job.added++;
      }

      const terms = prev?.terms || [];
      const term = job.keywords[job.cursor] || value['搜索词'];
      if (term && !terms.includes(term)) {
        terms.push(term);
      }

      const row = { ...value };
      if (job.project === 'web-lists') {
        row['序号'] = prev?.ordinal || job.total;
      }
      if (terms.length) {
        row['搜索词'] = terms.join('、');
      }

      store.put({
        job: id,
        identity: key,
        ordinal: prev?.ordinal || job.total,
        firstCycle: prev?.firstCycle || job.cycle,
        terms,
        value: row
      });
    }

    if (part.partial) job.partial = part.partial;
    if (part.round != null) job.round = part.round;
    if (part.scrollTop != null) job.scrollTop = part.scrollTop;

    if (part.complete && !job.completed.includes(part.complete)) {
      job.completed.push(part.complete);
      job.partial = '';
      log(job, '已保存第 ' + job.completed.length + ' 帖，累计 ' + job.total + ' 条。');
    }
  });
}

export function resetCursor(job) {
  job.completed = [];
  job.partial = '';
  job.round = 0;
  job.scrollTop = 0;
}

export const states = {
  ready: '待运行',
  running: '运行中',
  paused: '已暂停',
  stopped: '已结束',
  blocked: '等待人工处理',
  error: '运行异常',
  done: '已完成'
};
