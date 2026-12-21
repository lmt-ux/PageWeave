(() => {
  const app = globalThis.PageWeave;
  function identity(rule, row) {
    const key = rule.key && row[rule.key];
    return JSON.stringify([rule.id || rule.selector, key || row]);
  }

  function report(fields, rows, duplicates, empty, invalid) {
    const columns = fields.map(({ name }) => {
      const values = rows.map(row => row[name]).filter(Boolean);
      return { name, missing: rows.length - values.length, distinct: new Set(values).size };
    });
    const warnings = [];
    const title = columns.find(field => field.name === '标题');
    if (title && rows.length >= 3 && title.distinct === 1) warnings.push('标题全部相同，请检查选择器');
    if (invalid) warnings.push(invalid + ' 行缺少唯一标识，已按整行去重');
    const blanks = columns.reduce((n, field) => n + field.missing, 0);
    const total = fields.length * rows.length;
    return { columns, duplicates, empty, warnings, completeness: total ? Math.round(100 * (total - blanks) / total) : 0 };
  }
  app.quality = { identity, report };
})();