(() => {
  const app = globalThis.PageWeave;
  const { url, clean } = app.dom;
  function observeResources(since = 0) {
    const records = [];
    let overflow = false;
    function add(entries) {
      for (const entry of entries) {
        if (performance.timeOrigin + entry.startTime < since) continue;
        const path = url(entry.name);
        if (!path) continue;
        if (records.length >= 1800) {
          overflow = true;
          break;
        }
        records.push({
          path, type: entry.initiatorType, at: performance.timeOrigin + entry.startTime,
          startMs: Math.round(entry.startTime), durationMs: Math.round(entry.duration),
          transferBytes: entry.transferSize || null, status: entry.responseStatus || null
        });
      }
    }
    add(performance.getEntriesByType('resource'));
    const observer = new PerformanceObserver(list => add(list.getEntries()));
    observer.observe({ type: 'resource' });
    function snapshot() {
      add(observer.takeRecords());
      const scripts = Array.from(document.scripts).slice(0, 400).map(s => ({
        path: url(s.src), inline: !s.src, type: clean(s.type || 'classic', 60),
        async: s.async, defer: s.defer, inlineLength: s.src ? null : s.textContent.length
      }));
      const styles = Array.from(document.styleSheets).slice(0, 300).map(sheet =>
        ({ path: url(sheet.href), inline: !sheet.href, disabled: sheet.disabled }));
      return { entries: records.slice(), scripts, styles, overflow,
        scriptCount: document.scripts.length, styleCount: document.styleSheets.length };
    }
    return { snapshot, disconnect: () => observer.disconnect(), count: () => records.length };
  }
  app.observeResources = observeResources;
})();
