import { revisionFor } from '../services/history.js';
import '../collectors/privacy.js';
const { scrub } = globalThis.PageWeave.privacy;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase() {
  const request = indexedDB.open('PageWeave', 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    const stream = db.createObjectStore('stream', { autoIncrement:true });
    stream.createIndex('sessionId','sessionId');
    stream.createIndex('pageId','pageId');
    stream.createIndex('pageType',['pageId','type']);
    if (db.objectStoreNames.contains('sessions')) return;
    db.createObjectStore('sessions', { keyPath: 'id' });
    const pages = db.createObjectStore('pages', { keyPath: 'id' });
    pages.createIndex('sessionId', 'sessionId');
    const logs = db.createObjectStore('logs', { autoIncrement: true });
    logs.createIndex('sessionId', 'sessionId');
    logs.createIndex('pageId', 'pageId');
  };
  return requestResult(request);
}

export class ArchiveRepository {
  #database;

  async transaction(names, mode, handler) {
    this.#database ??= openDatabase();
    const db = await this.#database;
    const tx = db.transaction(names, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error('档案写入被中断'));
    });
    const stores = Object.fromEntries(names.map(name => [name, tx.objectStore(name)]));
    try {
      const result = await handler(stores);
      await done;
      return result;
    } catch (error) {
      try { tx.abort(); } catch { /* already closed */ }
      await done.catch(() => {});
      throw error;
    }
  }

  sessions() {
    return this.transaction(['sessions'], 'readonly', async ({ sessions }) => {
      const rows = scrub(await requestResult(sessions.getAll()));
      return rows.sort((a, b) => b.updatedAt - a.updatedAt);
    });
  }

  get(id) {
    return this.transaction(['sessions'], 'readonly', ({ sessions }) => requestResult(sessions.get(id)));
  }

  save(session) {
    return this.transaction(['sessions'], 'readwrite', ({ sessions }) => sessions.put(session));
  }

  // A snapshot, its event batch and the counters must be committed together.
  commit(session, page, events, pageId = session.pageId, changes = [], frames = [], collectedRows = null) {
    return this.transaction(['sessions','pages','logs','stream'], 'readwrite', async stores => {
      const write = entry => stores.stream.add({ ...entry, pageId, sessionId:session.id });
      if (changes.length) write({ type:'changes', changes });
      for (const frame of frames) write(frame);
      if (page) {
        const prior = await requestResult(stores.pages.get(page.id));
        const doc = session.documents.find(item => item.id === pageId);
        if (prior && !prior.historyStarted) {
          let previous;
          for (const version of prior.versions || []) {
            const versionPage = { dom:version,capturedAt:version.capturedAt };
            write(revisionFor(versionPage, previous, 0));
            previous = versionPage;
          }
          write(revisionFor(prior,previous,0));
          doc.revisionCount = (doc.revisionCount || 0) + (prior.versions?.length || 0) + 1;
        }
        const revision = revisionFor(page,prior,doc.lastChangeSeq || 0);
        write(revision);
        page.historyStarted = true;
        page.screenshots = prior?.screenshots || [];
        page.versions = prior?.versions || [];
        if (prior && prior.dom.html !== page.dom.html) {
          page.versions.push({ capturedAt: prior.capturedAt, html: prior.dom.html, count: prior.dom.count });
          page.versions = page.versions.slice(-2);
        }
        stores.pages.put(page);
      } else if (collectedRows?.length) {
        // SPA navigation already replaced the DOM. Preserve the outgoing list
        // without fabricating a new snapshot from the destination page.
        const prior = await requestResult(stores.pages.get(pageId));
        if (prior?.sessionId === session.id) stores.pages.put({...prior, collectedRows});
      }
      if (events.length) stores.logs.add({ sessionId: session.id, pageId, events });
      stores.sessions.put(session);
    });
  }

  async attachImage(session, pageId, image) {
    return this.transaction(['sessions','pages'], 'readwrite', async stores => {
      const page = await requestResult(stores.pages.get(pageId));
      if (!page || page.sessionId !== session.id) throw new Error('当前页尚未就绪');
      page.screenshots ??= [];
      if (page.screenshots.length >= 8) throw new Error('每页最多保存 8 张截图');
      page.screenshots.push(image);
      const doc = session.documents.find(item => item.id === pageId);
      doc.imageCount = page.screenshots.length;
      session.updatedAt = Date.now();
      stores.pages.put(page);
      stores.sessions.put(session);
    });
  }

  appendTraces(session,groups) {
    return this.transaction(['sessions','stream'],'readwrite',({sessions,stream})=>{
      for (const [pageId,rows] of groups) {
        stream.add({type:'trace',pageId,sessionId:session.id,rows});
      }
      sessions.put(session);
    });
  }

  traceData(pageId) {
    return this.transaction(['logs','stream'],'readonly',async ({logs,stream})=>{
      const [batches,...groups]=await Promise.all([
        requestResult(logs.index('pageId').getAll(pageId)),
        ...['trace','network','changes'].map(type=>requestResult(stream.index('pageType').getAll([pageId,type])))
      ]);
      return {events:batches.flatMap(b=>b.events),stream:groups.flat()};
    });
  }

  // One explicit selection per page. This stream entry survives later snapshots.
  async assignNetwork(sessionId,pageId,rows,tabId) {
    return this.transaction(['sessions','stream'],'readwrite',async ({sessions,stream}) => {
      const session = await requestResult(sessions.get(sessionId));
      const doc = session?.documents.find(d => d.id === pageId);
      if (!doc) throw new Error('页面档案不存在');
      if (rows.length && (!session.running || !Object.values(session.tracks || {}).some(t =>
        !t.closedAt && t.tabId === tabId && t.pageId === pageId))) throw new Error('当前标签已切换，请重新选择档案');
      if (rows.length > 3000) throw new Error('每页最多关联 3,000 条请求，请先筛选');
      const key = await requestResult(stream.index('pageType').getKey([pageId,'network']));
      const savedAt = Date.now();
      if (rows.length) {
        const entry = {type:'network',sessionId,pageId,at:savedAt,rows:scrub(rows)};
        if (key == null) stream.add(entry);
        else stream.put(entry,key);
      } else if (key != null) stream.delete(key);
      doc.networkCount = rows.length;
      doc.networkSavedAt = savedAt;
      session.updatedAt = savedAt;
      sessions.put(session);
    });
  }

  // Read a consistent export even while recorders keep sending observations.
  async exportSnapshot(id, onSession, onPage, filter = null) {
    return this.transaction(['sessions','pages','logs','stream'], 'readonly', async stores => {
      const session = scrub(await requestResult(stores.sessions.get(id)));
      if (!session) throw new Error('档案已被移除');
      onSession(session);
      for (const [index, doc] of session.documents.entries()) {
        if (filter?.pageId && filter.pageId !== doc.id) continue;
        if (filter?.segmentId && filter.segmentId!==doc.segmentId) continue;
        const page = scrub(await requestResult(stores.pages.get(doc.id)));
        if (!page) throw new Error('页面档案缺失，无法导出');
        const batches = filter && !filter.logs ? [] : await requestResult(stores.logs.index('pageId').getAll(doc.id));
        const stream = filter ? (await Promise.all(filter.types.map(type =>
          requestResult(stores.stream.index('pageType').getAll([doc.id,type]))))).flat() :
          await requestResult(stores.stream.index('pageId').getAll(doc.id));
        onPage(page, scrub(batches.flatMap(b => b.events)), index, stream);
      }
    });
  }

  page(id) {
    return this.transaction(['pages'], 'readonly', ({ pages }) => requestResult(pages.get(id))).then(scrub);
  }

  // Walk forward without retaining all historical structures in memory.
  visitRevisions(pageId, visit) {
    return this.transaction(['stream'],'readonly',({stream}) => new Promise((resolve,reject) => {
      const key = IDBKeyRange.only([pageId,'revision']);
      const cursor = stream.index('pageType').openCursor(key);
      let number = 0;
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        try {
          const row = cursor.result;
          if (!row || visit(row.value, ++number) === false) return resolve();
          row.continue();
        } catch (error) { reject(error); }
      };
    }));
  }

  recent(pageId, type, limit = 12) {
    return this.transaction(['stream'],'readonly',({stream}) => new Promise((resolve,reject) => {
      const cursor = stream.index('pageType').openCursor(IDBKeyRange.only([pageId,type]),'prev');
      const items = [];
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row || items.length >= limit) return resolve(items);
        items.push(row.value);
        row.continue();
      };
    }));
  }

  async events(pageId, limit = 250) {
    const batches = await this.transaction(['logs'], 'readonly', ({ logs }) =>
      new Promise((resolve, reject) => {
        const cursor = logs.index('pageId').openCursor(IDBKeyRange.only(pageId), 'prev');
        const events = [];
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row || events.length >= limit) return resolve(events.slice(0, limit));
          events.push(...row.value.events.reverse());
          row.continue();
        };
      })
    );
    return scrub(batches);
  }

  remove(id) {
    return this.transaction(['sessions','pages','logs','stream'], 'readwrite', stores => {
      stores.sessions.delete(id);
      for (const name of ['pages', 'logs', 'stream']) {
        const cursor = stores[name].index('sessionId').openKeyCursor(IDBKeyRange.only(id));
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (!row) return;
          stores[name].delete(row.primaryKey);
          row.continue();
        };
      }
    });
  }
}
