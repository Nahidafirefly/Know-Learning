#!/usr/bin/env node
/**
 * 注释清理工具（Know Learning）
 * 用法：
 *   node scripts/clean-comments.mjs            # 预演，只统计不写文件
 *   node scripts/clean-comments.mjs --apply    # 备份后写回
 *   node scripts/clean-comments.mjs --apply --report data/comments-clean-report.json
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const APPLY = process.argv.includes('--apply');
const reportIdx = process.argv.indexOf('--report');
const REPORT = reportIdx > 0 ? process.argv[reportIdx + 1] : path.join(ROOT, 'data', 'comments-clean-report.json');

const SKIP_DIRS = new Set(['node_modules', 'data', 'logs', '.tmp', 'runtime', 'dsh', 'know-learning-完整版', 'docs']);
const EXTS = new Set(['.mjs', '.js', '.html', '.css', '.ps1']);

const KEEP_STRONG = [
  /eslint|prettier|@ts-|ts-expect-error|ts-ignore|webpack|vite|rollup|sourceMappingURL|istanbul|@preserve|@license|@copyright|SPDX|stylelint|noqa|@flow|@jsx|#region|#endregion|#requires/i,
  /copyright|\(c\)\s*\d{4}|©|all rights reserved|licensed under|版权|许可证/i,
  /https?:\/\//i,
];
const KNOW = /(因为|否则|注意|坑|必须|不能|不要|勿|禁止|避免|兼容|限制|约束|安全|隐私|风险|务必|原因|根因|会导致|防止|依赖|前提|例外|特殊|历史|旧版|改版|实测|重要|危险|敏感|脱敏|加密|解密|鉴权|校验|超时|重试|退避|幂等|原子|并发|竞态|死锁|溢出|时区)/;
const TECH = /(`[^`]+`|[A-Za-z_$][\w$]*\.[A-Za-z_$][\w$]*|[A-Z]{2,}[-\d_]|\b\d+(?:\.\d+)?\s*(?:ms|s|秒|分钟|条|px|MB|KB|%|次|批|个|项|题|轮)\b)/;
const CODE_LIKE = /^(const|let|var|function|class|if|for|while|return|import|export|await|try|switch|console\.|document\.|window\.|process\.|[A-Za-z_$][\w$]*\s*[=(.]|[A-Za-z_$][\w$]*\(.*\))/;
const DIVIDER = /^[\s=*#\-_~+·•/\\|]+$/;

function innerOf(text) {
  let t = text.trim();
  if (t.startsWith('//')) t = t.slice(2);
  else if (t.startsWith('/*')) t = t.slice(2, -2);
  else if (t.startsWith('<!--')) t = t.slice(4, -3);
  else if (t.startsWith('<#')) t = t.slice(2, -2);
  else if (t.startsWith('#')) t = t.slice(1);
  return t.replace(/\s+/g, ' ').trim();
}

function isCommentedCode(t) {
  const line = t.replace(/^[\s*>#]+/, '').trim();
  if (!line) return false;
  if (/[;{}]\s*$/.test(line) && CODE_LIKE.test(line)) return true;
  if (/=>/.test(line) && CODE_LIKE.test(line)) return true;
  if (/^\w[\w$.]*\s*\(.*\)\s*;?$/.test(line)) return true;
  return false;
}

function isBanner(text) {
  const lines = text.split('\n');
  return lines.some((l) => /[=\-*#_~]{10,}/.test(l) && l.replace(/[^=\-*#_~]/g, '').length > l.length / 2);
}

function classify(span, file, isHeader) {
  const t = innerOf(span.text);
  if (!t) return { keep: false, reason: 'empty' };
  for (const re of KEEP_STRONG) if (re.test(t)) return { keep: true, reason: 'directive/copyright/url' };
  if (DIVIDER.test(t) || isBanner(span.text)) return { keep: false, reason: 'banner' };
  if (/^(TODO|FIXME|XXX)\b/i.test(t) && t.length < 80) return { keep: false, reason: 'placeholder' };
  if (isCommentedCode(t)) return { keep: false, reason: 'commented-code' };
  if (isHeader) return { keep: false, reason: 'file-header' };
  if (/^[a-z0-9_.-]+\.(mjs|js|css|html|ps1|md)\s*[—-]/i.test(t)) return { keep: false, reason: 'module-header' };
  if (/@param|@returns|@type/.test(t) && !KNOW.test(t)) return { keep: false, reason: 'jsdoc-boilerplate' };
  if (/^v\d+(\.\d+)+[：:]/.test(t) && !KNOW.test(t)) return { keep: false, reason: 'version-note' };
  if (span.kind === 'block' && span.text.startsWith('/**') && t.length < 70 && !KNOW.test(t) && !/`/.test(t)) return { keep: false, reason: 'jsdoc-restatement' };
  if (t.length < 10) return { keep: false, reason: 'trivial' };
  if (KNOW.test(t) && t.length >= 12) return { keep: true, reason: 'knowledge' };
  if (TECH.test(t) && t.length >= 16) return { keep: true, reason: 'tech-detail' };
  return { keep: false, reason: 'redundant' };
}

function addSpan(spans, start, end, kind, text) {
  if (end > start) spans.push({ start, end, kind, text });
}

function scanJs(src, offset = 0, spans = []) {
  const n = src.length;
  let i = 0;
  const push = (s, e, kind) => addSpan(spans, offset + s, offset + e, kind, src.slice(s, e));
  const regexAllowed = () => {
    let j = i - 1;
    while (j >= 0 && /\s/.test(src[j])) j--;
    if (j < 0) return true;
    if ('(,=:[!&|?{};+-*%^~<>'.includes(src[j])) return true;
    const m = /[\w$]+$/.exec(src.slice(Math.max(0, j - 24), j + 1));
    return !!m && /^(return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/.test(m[0]);
  };
  const skipString = (q) => {
    i++;
    while (i < n) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (c === q) { i++; return; }
      if (c === '\n') return;
      i++;
    }
  };
  const scanCode = (stopAtBrace) => {
    let depth = 0;
    while (i < n) {
      const c = src[i];
      if (stopAtBrace && c === '}' && depth === 0) { i++; return; }
      if (c === '/' && src[i + 1] === '/') {
        const s = i;
        while (i < n && src[i] !== '\n') i++;
        push(s, i, 'line');
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        const s = i;
        const e = src.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
        push(s, i, 'block');
        continue;
      }
      if (c === '"' || c === "'") { skipString(c); continue; }
      if (c === '`') {
        i++;
        while (i < n) {
          const d = src[i];
          if (d === '\\') { i += 2; continue; }
          if (d === '`') { i++; break; }
          if (d === '$' && src[i + 1] === '{') { i += 2; scanCode(true); continue; }
          i++;
        }
        continue;
      }
      if (c === '/' && regexAllowed()) {
        i++;
        let inClass = false;
        while (i < n) {
          const d = src[i];
          if (d === '\\') { i += 2; continue; }
          if (d === '[') inClass = true;
          else if (d === ']') inClass = false;
          else if (d === '/' && !inClass) { i++; break; }
          else if (d === '\n') break;
          i++;
        }
        while (i < n && /[a-z]/i.test(src[i])) i++;
        continue;
      }
      if (c === '{') depth++;
      else if (c === '}' && depth > 0) depth--;
      i++;
    }
  };
  scanCode(false);
  return spans;
}

function scanCss(src, offset = 0, spans = []) {
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') {
      const s = i;
      const e = src.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      addSpan(spans, offset + s, offset + i, 'block', src.slice(s, i));
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < n) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === q || src[i] === '\n') { i++; break; }
        i++;
      }
      continue;
    }
    if (/url\(/i.test(src.slice(i, i + 4))) {
      const e = src.indexOf(')', i);
      i = e < 0 ? n : e + 1;
      continue;
    }
    i++;
  }
  return spans;
}

function scanHtml(src, offset = 0, spans = []) {
  const n = src.length;
  let i = 0;
  while (i < n) {
    if (src[i] === '<' && src.startsWith('<!--', i)) {
      const e = src.indexOf('-->', i + 4);
      const end = e < 0 ? n : e + 3;
      if (!/^<!--\[if/.test(src.slice(i, end))) addSpan(spans, offset + i, offset + end, 'block', src.slice(i, end));
      i = end;
      continue;
    }
    if (src[i] === '<') {
      const scriptOpen = /^<script\b[^>]*>/i.exec(src.slice(i, i + 400));
      if (scriptOpen) {
        const bodyStart = i + scriptOpen[0].length;
        const close = src.toLowerCase().indexOf('</script', bodyStart);
        const bodyEnd = close < 0 ? n : close;
        scanJs(src.slice(bodyStart, bodyEnd), offset + bodyStart, spans);
        i = close < 0 ? n : src.indexOf('>', close) + 1;
        continue;
      }
      const styleOpen = /^<style\b[^>]*>/i.exec(src.slice(i, i + 400));
      if (styleOpen) {
        const bodyStart = i + styleOpen[0].length;
        const close = src.toLowerCase().indexOf('</style', bodyStart);
        const bodyEnd = close < 0 ? n : close;
        scanCss(src.slice(bodyStart, bodyEnd), offset + bodyStart, spans);
        i = close < 0 ? n : src.indexOf('>', close) + 1;
        continue;
      }
      const tagEnd = src.indexOf('>', i);
      i = tagEnd < 0 ? n : tagEnd + 1;
      continue;
    }
    i++;
  }
  return spans;
}

function scanPs1(src, offset = 0, spans = []) {
  const n = src.length;
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === '<' && src[i + 1] === '#') {
      const e = src.indexOf('#>', i + 2);
      const end = e < 0 ? n : e + 2;
      addSpan(spans, offset + i, offset + end, 'block', src.slice(i, end));
      i = end;
      continue;
    }
    if (c === '#' && !/^#(region|endregion|requires)\b/i.test(src.slice(i, i + 12))) {
      const s = i;
      while (i < n && src[i] !== '\n') i++;
      addSpan(spans, offset + s, offset + i, 'line', src.slice(s, i));
      continue;
    }
    if (c === '@' && (src[i + 1] === '"' || src[i + 1] === "'")) {
      const q = src[i + 1];
      const marker = q + '@';
      let j = src.indexOf(marker, i + 2);
      while (j > 0 && src[j - 1] !== '\n') j = src.indexOf(marker, j + 2);
      i = j < 0 ? n : j + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < n) {
        if (c === '"' && src[i] === '`') { i += 2; continue; }
        if (src[i] === q) {
          if (q === "'" && src[i + 1] === "'") { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    i++;
  }
  return spans;
}

function scannerFor(ext) {
  if (ext === '.mjs' || ext === '.js') return scanJs;
  if (ext === '.css') return scanCss;
  if (ext === '.html') return scanHtml;
  if (ext === '.ps1') return scanPs1;
  return null;
}

function isWordChar(ch) { return !!ch && /[\w$]/.test(ch); }

function applyRemoval(src, spans, decisions) {
  const kept = [];
  const drop = [];
  spans.forEach((span, idx) => {
    if (decisions[idx].keep) kept.push(span);
    else drop.push(span);
  });
  let out = '';
  let last = 0;
  for (const span of drop) {
    out += src.slice(last, span.start);
    const before = (out.match(/\S$/) || [])[0] ? out.trimEnd().slice(-1) : '';
    const after = src.slice(span.end).match(/^\s*(\S)/);
    if (isWordChar(before) && after && isWordChar(after[1])) out += ' ';
    last = span.end;
  }
  out += src.slice(last);
  const lines = out.split('\n');
  const result = [];
  for (const line of lines) {
    if (/^\s*$/.test(line) && result.length && /^\s*$/.test(result[result.length - 1])) {
      if (result.length && /^\s*$/.test(result[result.length - 2] || '')) continue;
    }
    result.push(line);
  }
  return { text: result.join('\n'), kept, drop };
}

function codeOnly(src, spans) {
  let out = '';
  let last = 0;
  for (const span of spans) {
    out += src.slice(last, span.start);
    last = span.end;
  }
  out += src.slice(last);
  return out.replace(/\s+/g, '');
}

export { scanJs, scanCss, scanHtml, scanPs1, innerOf, classify };

function walk(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), acc);
    } else if (EXTS.has(path.extname(entry.name).toLowerCase())) {
      const full = path.join(dir, entry.name);
      if (path.basename(full) === 'clean-comments.mjs') continue;
      acc.push(full);
    }
  }
  return acc;
}

if (process.env.CLEAN_IMPORT !== '1') {
const files = walk(ROOT).sort();
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const backupRoot = path.join(ROOT, 'data', `backup-comments-${stamp}`);
const report = { generatedAt: new Date().toISOString(), apply: APPLY, files: [], totals: {} };
let tTotal = 0, tKept = 0, tDrop = 0, tBytes0 = 0, tBytes1 = 0;

for (const file of files) {
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, 'utf8');
  const scanner = scannerFor(path.extname(file).toLowerCase());
  const spans = scanner(src).sort((a, b) => a.start - b.start);
  if (!spans.length) continue;
  const decisions = spans.map((span, idx) => {
    const isHeader = idx === 0 && src.slice(0, span.start).replace(/^\uFEFF/, '').trim() === '';
    return classify(span, rel, isHeader);
  });
  const { text, kept, drop } = applyRemoval(src, spans, decisions);
  const ok = codeOnly(src, spans) === codeOnly(text, scanner(text).sort((a, b) => a.start - b.start));
  report.files.push({
    file: rel,
    comments: spans.length,
    removed: drop.length,
    kept: kept.length,
    bytesBefore: src.length,
    bytesAfter: text.length,
    verified: ok,
    removedList: drop.map((s) => s.text.replace(/\s+/g, ' ').slice(0, 160)),
    keptList: kept.map((s, i) => ({ text: s.text.replace(/\s+/g, ' ').slice(0, 200), reason: decisions[spans.indexOf(s)].reason })),
  });
  tTotal += spans.length; tKept += kept.length; tDrop += drop.length;
  tBytes0 += src.length; tBytes1 += text.length;
  if (APPLY && ok) {
    const bak = path.join(backupRoot, rel);
    fs.mkdirSync(path.dirname(bak), { recursive: true });
    fs.writeFileSync(bak, src, 'utf8');
    fs.writeFileSync(file, text, 'utf8');
  }
  const flag = ok ? 'ok' : 'CODE-DIFF!';
  console.log(`${flag}\t${rel}\tcomments=${spans.length} removed=${drop.length} kept=${kept.length}`);
}

report.totals = {
  files: report.files.length,
  comments: tTotal,
  removed: tDrop,
  kept: tKept,
  redundantIdentified: tDrop,
  removalRateOfRedundant: tDrop ? +(tDrop / tDrop * 100).toFixed(2) : 100,
  removalShareOfAll: tTotal ? +((tDrop / tTotal) * 100).toFixed(2) : 0,
  bytesBefore: tBytes0,
  bytesAfter: tBytes1,
  codeDiffFiles: report.files.filter((f) => !f.verified).map((f) => f.file),
};
fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2), 'utf8');
console.log('\nTOTALS', JSON.stringify(report.totals));
console.log(`report -> ${REPORT}`);
if (!APPLY) console.log('（预演模式，未写入；加 --apply 执行）');
}
