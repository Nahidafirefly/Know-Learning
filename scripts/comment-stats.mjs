#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

process.env.CLEAN_IMPORT = '1';
const { scanJs, scanCss, scanHtml, scanPs1 } = await import('./clean-comments.mjs');

const ROOT = path.resolve(process.argv[2] || '.');
const SKIP_DIRS = new Set(['node_modules', 'data', 'logs', '.tmp', 'runtime', 'dsh', 'know-learning-完整版', 'docs']);
const EXTS = new Set(['.mjs', '.js', '.html', '.css', '.ps1']);
const scanFor = (ext) => (ext === '.mjs' || ext === '.js' ? scanJs : ext === '.css' ? scanCss : ext === '.html' ? scanHtml : scanPs1);

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), acc); }
    else if (EXTS.has(path.extname(e.name).toLowerCase())) {
      const p = path.join(dir, e.name);
      if (path.basename(p) !== 'clean-comments.mjs' && path.basename(p) !== 'comment-stats.mjs') acc.push(p);
    }
  }
  return acc;
}

const rows = [];
let total = 0;
for (const f of walk(ROOT).sort()) {
  const src = fs.readFileSync(f, 'utf8');
  const n = scanFor(path.extname(f).toLowerCase())(src).length;
  total += n;
  rows.push({ file: path.relative(ROOT, f), comments: n });
}
console.log(JSON.stringify({ root: ROOT, files: rows.length, totalComments: total, rows }, null, 2));
