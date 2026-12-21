export function download(name, content, type = 'text/plain;charset=utf-8') {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function csv(rows) {
  const fields = [...new Set(rows.flatMap(row => Object.keys(row || {})))];
  function cell(raw) {
    const value = String(raw ?? '');
    const safe = /^[\s]*[=+\-@]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  const data = [fields, ...rows.map(row => fields.map(key => row[key]))];
  return '\ufeff' + data.map(row => row.map(cell).join(',')).join('\r\n');
}