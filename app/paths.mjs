/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.19.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */

// 与安装后（<root>/app + <root>/cx 等）两种布局都兼容。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
export const MODULE_ROOT = path.resolve(APP_DIR, '..');

function resolveModuleDir(name) {
  const candidates = [path.join(APP_DIR, name), path.join(MODULE_ROOT, name)];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[1];
}

export const UI_DIR = resolveModuleDir('ui');
export const CX_DIR = resolveModuleDir('cx');
export const ENGINE_DIR = resolveModuleDir('engine');
export const BOOTSTRAP_DIR = resolveModuleDir('bootstrap');

const portableRoot = path.resolve(APP_DIR, '..');
const defaultRoot = portableRoot;
export const ROOT = path.resolve(process.env.CX_APP_ROOT || defaultRoot);

export const DIRS = {
  root: ROOT,
  app: APP_DIR,
  data: path.join(ROOT, 'data'),
  logs: path.join(ROOT, 'logs'),
  dsh: path.join(ROOT, 'dsh'),
  runtime: path.join(ROOT, 'runtime'),
  dshHome: path.join(ROOT, 'data', 'dsh-home'),
  chaoxingData: path.join(ROOT, 'data', 'chaoxing'),
  edgeProfile: path.join(ROOT, 'data', 'edge-profile'),
  jobs: path.join(ROOT, 'data', 'jobs'),
  materials: path.join(ROOT, 'data', 'materials'),
  downloads: path.join(ROOT, 'data', 'downloads'),
  tmp: path.join(ROOT, 'data', 'tmp'),
};

export function ensureDirs(extra = []) {
  const list = [
    DIRS.data, DIRS.logs, DIRS.jobs, DIRS.materials, DIRS.downloads,
    DIRS.tmp, DIRS.dshHome, DIRS.chaoxingData, DIRS.edgeProfile, ...extra,
  ];
  for (const d of list) fs.mkdirSync(d, { recursive: true });
}

/** 找可执行的 DSH 入口（优先 lib/bin.js；桌面版只有 dsh.cmd 时返回垫片，由 engine 用 cmd.exe 启动）。 */
export function findDshBin() {
  const candidates = [
    path.join(DIRS.dsh, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    path.join(DIRS.dsh, 'lib', 'bin.js'),
    path.join(DIRS.runtime, 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
  ];
  // start.ps1 可能把 CX_DSH 设为 dsh.cmd：换算成同目录下的 lib/bin.js，避免 `node dsh.cmd` 崩溃
  const envDsh = process.env.CX_DSH || '';
  if (envDsh) {
    if (/\.(cmd|bat)$/i.test(envDsh)) {
      candidates.push(path.join(path.dirname(envDsh), 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
      candidates.push(envDsh);
    } else {
      candidates.push(envDsh);
    }
  }
  // 桌面版安装包自带的 dsh.cmd
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  candidates.push(path.join(localAppData, 'Programs', 'DeepSeek Harness', 'resources', 'runtime', 'cli', 'bin', 'dsh.cmd'));
  
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(DIRS.data, 'env.json'), 'utf8').replace(/^\uFEFF/, ''));
    if (saved && saved.dsh && saved.dsh.path) candidates.push(saved.dsh.path);
  } catch {
    
  }
  candidates.push(
    path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'npm', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js',
    ),
  );
  for (const c of candidates) {
    if (!c) continue;
    if (!/\.(js|cmd|bat|exe)$/i.test(c)) continue;
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    } catch {
      
    }
  }
  return null;
}

export const isWindows = process.platform === 'win32';


/** Windows 文件名安全化：作业 id 里可能出现 exam:123 这类的冒号等字符 */
export function safeDirName(id) {
  const s = String(id == null ? "" : id).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^\.+$/, "_").trim();
  return (s || "_").slice(0, 120);
}
