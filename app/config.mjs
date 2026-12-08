/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.19.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */
// 配置读写（data/config.json）。敏感信息不放这里，见 secret.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { DIRS } from './paths.mjs';
import { DEFAULT_API } from '../engine/api.mjs';

const CONFIG_FILE = path.join(DIRS.data, 'config.json');

export const DEFAULT_CONFIG = {
  port: 8765,
  autoSubmit: true,          
  targetAccuracy: 0.99,      
  highAccuracy: false,       
  reviewBeforeSubmit: true,  
  model: { provider: 'deepseek-official', model: 'deepseek-flash' },
  // AI 接口来源：官方 / 中转站（OpenAI 兼容或 Messages 兼容），见 engine/api.mjs
  api: { ...DEFAULT_API, models: [] },
  engineTimeoutSec: 300,
  loginTimeoutSec: 300,
  workTimeoutSec: 300,
  dshVersion: '0.1.7-rc.2',
  httpOnly: false,           
  lastCourseRefresh: null,
  // 易班（yiban.cn）：Node 版，登录用受控 Edge 过点选验证码，其余走 HTTP
  yiban: {
    accounts: [],            
    postType: '学院-机电工程学院', 
    postBoard: '校园大杂烩',     
    titlePre: '【机电工程学院】',
    tasks: { checkin: true, like: true, mmComment: false, post: true },
    limits: { up: 45, mm: 4, post: 2 },
    maximizeRounds: 6,       
    strictMatch: false,
  },
  
  studia: {
    enabled: true,
    root: '',
    port: 8720,
  },
};

function deepMerge(base, patch) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = deepMerge(out[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const text = fs.readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, '');
      return deepMerge(DEFAULT_CONFIG, JSON.parse(text));
    }
  } catch (e) {
    console.warn('[config] 读取失败，使用默认配置:', e.message);
  }
  return { ...DEFAULT_CONFIG };
}

export function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  const tmp = `${CONFIG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);
  return cfg;
}
