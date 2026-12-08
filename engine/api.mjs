/**
 * Know Learning (Chaoxing · Zhihuishu · Yiban Assistant) v1.19.0
 * Copyright (c) 2026 Yu Mile. All rights reserved.
 * SPDX-License-Identifier: LicenseRef-Academic-NonCommercial-1.0
 * Powered by DeepSeek（AI 辅助开发）
 */
/**
 * api.mjs — AI 接口来源（DeepSeek 官方 / 中转站）的统一描述与校验。
 *
 * 两种协议：
 *   anthropic —— Claude / DeepSeek Messages 兼容（中转站常见 /anthropic 路径）。
 *                走 DSH 自带 dsh-llm-deepseek，provider 仍叫 deepseek-official，
 *                只把 baseURL 指向中转站（官方适配器原生支持 baseURL）。
 *   openai    —— OpenAI Chat Completions 兼容（/v1/chat/completions）。
 *                走 dsh-llm-pi-ai，声明一个名为 relay 的 provider。
 *
 * 所有字段都只存在本机 data/config.json；Key 单独走 DPAPI 加密。
 */

export const OFFICIAL_BASE_URL = 'https://api.deepseek.com/anthropic';
export const OPENAI_RELAY_PROVIDER = 'relay';

export const API_MODES = ['official', 'relay'];
export const API_PROTOCOLS = ['anthropic', 'openai'];

export const DEFAULT_API = Object.freeze({
  mode: 'official',
  protocol: 'anthropic',
  baseUrl: '',
  model: 'deepseek-flash',
  models: [],
});

const MAX_MODELS = 300;

function cleanUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}


export function normalizeApi(input) {
  const raw = input && typeof input === 'object' ? input : {};
  const mode = API_MODES.includes(raw.mode) ? raw.mode : 'official';
  const protocol = API_PROTOCOLS.includes(raw.protocol) ? raw.protocol : 'anthropic';
  const model = String(raw.model || raw.name || '').trim().slice(0, 200) || 'deepseek-flash';
  const models = Array.isArray(raw.models)
    ? [...new Set(raw.models.map((m) => String(m || '').trim()).filter(Boolean))].slice(0, MAX_MODELS)
    : [];
  return {
    mode,
    protocol,
    baseUrl: cleanUrl(raw.baseUrl),
    model,
    models,
  };
}

/** 校验 api 配置；返回 { ok, api, reason } */
export function validateApi(input) {
  const api = normalizeApi(input);
  if (!api.model) return { ok: false, api, reason: '请填写模型名称（例如 deepseek-flash / gpt-4o-mini）' };
  if (api.mode === 'relay') {
    if (!api.baseUrl) return { ok: false, api, reason: '选择中转站时必须填写 Base URL' };
    let parsed;
    try {
      parsed = new URL(api.baseUrl);
    } catch {
      return { ok: false, api, reason: 'Base URL 不是合法网址' };
    }
    if (!/^https?:$/.test(parsed.protocol)) return { ok: false, api, reason: 'Base URL 必须以 http:// 或 https:// 开头' };
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return { ok: false, api, reason: 'Base URL 不能包含账号、查询参数（?）或锚点（#）' };
    }
  }
  return { ok: true, api, reason: '' };
}


export function apiModelOption(input) {
  const api = normalizeApi(input);
  const provider = api.mode === 'relay' && api.protocol === 'openai' ? OPENAI_RELAY_PROVIDER : 'deepseek-official';
  return { provider, model: api.model };
}


export function apiRoot(input) {
  const api = normalizeApi(input);
  return api.baseUrl || OFFICIAL_BASE_URL;
}


export function endpointUrl(input, kind) {
  const api = normalizeApi(input);
  const root = apiRoot(api).replace(/\/+$/, '');
  const base = /\/v1$/i.test(root) ? root : `${root}/v1`;
  if (api.protocol === 'openai') return kind === 'models' ? `${base}/models` : `${base}/chat/completions`;
  return kind === 'models' ? `${base}/models` : `${base}/messages`;
}


export function providerYamlRows(input) {
  const api = normalizeApi(input);
  if (api.mode !== 'relay') return [];
  const q = (value) => {
    const s = String(value);
    return /^[A-Za-z0-9_.:/@+\-=]+$/.test(s) ? s : `'${s.replace(/'/g, "''")}'`;
  };
  if (api.protocol === 'openai') {
    return [
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      `      ${OPENAI_RELAY_PROVIDER}:`,
      `        displayName: ${q('中转站')}`,
      '        apiKeyEnv: DEEPSEEK_API_KEY',
      '        api: openai-completions',
      `        baseURL: ${q(api.baseUrl)}`,
      '        models:',
      `          - id: ${q(api.model)}`,
      `            name: ${q(api.model)}`,
      '            contextWindow: 131072',
    ];
  }
  return [
    '- id: llm-deepseek',
    '  config:',
    '    apiKeyEnv: DEEPSEEK_API_KEY',
    `    baseURL: ${q(api.baseUrl)}`,
    '    models:',
    `      - id: ${q(api.model)}`,
    `        name: ${q(api.model)}`,
    '        contextWindow: 1048576',
  ];
}


export function describeApi(input) {
  const api = normalizeApi(input);
  if (api.mode !== 'relay') return `DeepSeek 官方 · ${api.model}`;
  const proto = api.protocol === 'openai' ? 'OpenAI 兼容' : 'Messages 兼容';
  return `中转站（${proto}） · ${api.model}`;
}