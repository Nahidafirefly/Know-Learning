/**
 * quiz-page-check.mjs — 章节测验「读题/填答同页」最小自检（无网络、无真实浏览器）
 * 运行：node scripts/quiz-page-check.mjs
 * 验证 gotoTaskPage：页面已停在 taskUrl 时不再重新导航（避免章节测验重新抽题导致题号不匹配）；
 * 页面不在 taskUrl 时仍正常导航。通过 fillAnswers 走真实 ensureLoggedIn 路径。
 */
import assert from 'node:assert/strict';
import { fillAnswers, buildFillJs } from '../cx/submit.mjs';

const TASK = 'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew?workId=55848406&workAnswerId=55774542';
const work = { workId: '55848406', taskUrl: TASK, name: '单元测验', courseId: '266639259', classId: '153481129' };
const answers = { 405921224: 'A' };
const loginCookies = [
  { name: '_uid', value: '123', domain: '.chaoxing.com', path: '/' },
  { name: '_d', value: 'abc', domain: '.chaoxing.com', path: '/' },
];

function makeEnv(startUrl) {
  const nav = [];
  let cur = startUrl;
  const page = {
    async url() { return cur; },
    async navigate(u) { nav.push(String(u)); cur = String(u); return cur; },
    async bodyText() { return '个人中心 我的课程 课程列表'; },
    async setCookies(cs) { return (cs || []).length; },
    async waitFor() { return true; },
    async eval(expr) {
      if (expr.includes('const out = {}')) return JSON.stringify({ 405921224: { checked: ['A'], hidden: 'A', text: '' } });
      return JSON.stringify({ 405921224: 'A' });
    },
  };
  const browser = { async ensureStarted() { return page; }, async cookies() { return loginCookies; } };
  const session = { async load() { return { cookies: loginCookies }; }, async save() {} };
  return { browser, session, page, nav };
}

// 1) 页面已停在作答页（openWork 之后）：不得重新导航到 taskUrl
{
  const { browser, session, nav } = makeEnv(TASK);
  const r = await fillAnswers(browser, session, work, answers, { log: () => {} });
  assert.equal(r.ok, true);
  assert.equal(nav.filter((u) => u === TASK).length, 0, '已在作答页时不应重新加载 taskUrl（会重新抽题）');
}

// 2) 页面不在作答页：仍须导航到 taskUrl
{
  const { browser, session, nav } = makeEnv('about:blank');
  const r = await fillAnswers(browser, session, work, answers, { log: () => {} });
  assert.equal(r.ok, true);
  assert.ok(nav.includes(TASK), '不在作答页时应导航到 taskUrl');
}

// 3) 判断题：答案 true/false 必须映射到 value="true"/"false" 的 radio（不是 A/B 字母）
{
  const js = buildFillJs({ answers: { 405921226: 'true', 405921224: 'false' } });
  assert.ok(js.includes("has('true')") && js.includes("has('false')"), '判断题应识别 true/false 选项');
  assert.ok(js.includes('NOCTRL'), '找不到可填控件时应报 NOCTRL 而不是“题号不匹配”');
}

// 4) 找不到控件时给的是「没有可填控件」而不是「题号不匹配」
{
  const { browser, session, page } = makeEnv(TASK);
  page.eval = async (expr) => (expr.includes('const out = {}')
    ? JSON.stringify({ 405921224: { checked: [], hidden: '', text: '' } })
    : JSON.stringify({ 405921224: 'NOCTRL' }));
  await assert.rejects(
    () => fillAnswers(browser, session, work, answers, { log: () => {} }),
    /没有可填写的控件/,
  );
}

console.log('quiz-page-check: ALL PASS');
