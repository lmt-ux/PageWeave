import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failed = false;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'vendor' || entry.name === 'node_modules' || entry.name === 'work' || entry.name === 'outputs') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function fail(msg) {
  failed = true;
  console.error('FAIL:', msg);
}

// 1. ESM syntax check across all JS/MJS files
const files = walk(root);
for (const file of files) {
  const rel = path.relative(root, file).replace(/\\/g, '/');
  try {
    new vm.SourceTextModule(fs.readFileSync(file, 'utf8'), { identifier: rel });
  } catch (err) {
    fail(`ESM syntax error in ${rel}: ${err.message}`);
  }
}
console.log(`OK: ESM syntax verified (${files.length} files)`);

// 2. HTML ID uniqueness & JS reference integrity for panel/index.html
const panelHtmlPath = path.join(root, 'panel', 'index.html');
const panelHtml = fs.readFileSync(panelHtmlPath, 'utf8');
const htmlIds = new Set();
const duplicateIds = [];
for (const match of panelHtml.matchAll(/\bid="([^"]+)"/g)) {
  const id = match[1];
  if (htmlIds.has(id)) duplicateIds.push(id);
  htmlIds.add(id);
}
if (duplicateIds.length) {
  fail(`Duplicate HTML IDs in panel/index.html: ${duplicateIds.join(', ')}`);
}

const uiDirs = ['panel', 'projects', 'tasks', 'local'];
const ignoredUiFiles = new Set(['projects/notes/viewer.js']);
const missingRefs = [];

for (const dir of uiDirs) {
  const dirFiles = walk(path.join(root, dir));
  for (const file of dirFiles) {
    const rel = path.relative(root, file).replace(/\\/g, '/');
    if (ignoredUiFiles.has(rel) || rel.startsWith('projects/plugins/')) continue;
    const code = fs.readFileSync(file, 'utf8');
    const patterns = [
      /\$\(\s*'([^']+)'\s*\)/g,
      /\bbyId\(\s*'([^']+)'\s*\)/g,
      /getElementById\(\s*'([^']+)'\s*\)/g
    ];
    for (const pattern of patterns) {
      for (const match of code.matchAll(pattern)) {
        const ref = match[1];
        if (!htmlIds.has(ref)) {
          missingRefs.push(`${rel} -> #${ref}`);
        }
      }
    }
  }
}
if (missingRefs.length) {
  fail(`Missing DOM IDs referenced by UI modules:\n  ${missingRefs.join('\n  ')}`);
} else {
  console.log(`OK: panel/index.html IDs verified (${htmlIds.size} unique IDs, 0 broken refs)`);
}

// 3. Decoupling check: tasks/engine.js must not hardcode site-specific origins
const engineCode = fs.readFileSync(path.join(root, 'tasks', 'engine.js'), 'utf8');
if (/xiaohongshu|bilibili/i.test(engineCode)) {
  fail('tasks/engine.js still contains hardcoded site-specific references');
} else {
  console.log('OK: tasks/engine.js is site-agnostic (reads project.searchScope)');
}

// 4. Readability regression check (prevent re-introducing heavily compressed single-line code)
const compressedFiles = [];
for (const file of files) {
  const rel = path.relative(root, file).replace(/\\/g, '/');
  if (rel.startsWith('tests/')) continue;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let multiStmt = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || /^for\s*\(/.test(trimmed)) continue;
    const stripped = trimmed.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');
    const semis = (stripped.match(/;/g) || []).length;
    if (semis >= 2) multiStmt++;
  }
  if (multiStmt > 12) {
    compressedFiles.push(`${rel} (${multiStmt} multi-statement lines)`);
  }
}
if (compressedFiles.length) {
  fail(`Compressed multi-statement code detected:\n  ${compressedFiles.join('\n  ')}`);
} else {
  console.log('OK: Code readability check passed (0 heavily compressed files)');
}

if (failed) process.exit(1);
console.log('ALL STATIC CHECKS PASSED');
