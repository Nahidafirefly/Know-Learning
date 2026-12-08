/**
 * handoff-check.mjs — 交件链路最小自检（无框架、无网络、无浏览器）
 * 运行：node scripts/handoff-check.mjs
 * 覆盖：analyzeHandoff 信任边界（支持/各类拒绝）+ submitCurrentHandoff 提交前校验分支。
 */
import assert from 'node:assert/strict';
import { analyzeHandoff, handoffError } from '../cx/handoff.mjs';
import { submitCurrentHandoff } from '../cx/submit.mjs';

const ORIGIN = 'https://mooc2-ans.chaoxing.com';
const Q = 'workId=123&courseId=456&classId=789&answerId=111&cpi=222';
const URL = `${ORIGIN}/mooc-ans/mooc2/work/dowork?${Q}`;
const ACTION = `${ORIGIN}/mooc-ans/mooc2/work/add?${Q}`;
const work = { workId: '123', courseId: '456', classId: '789', answerId: '111', name: '附件作业', status: '未完成', kind: 'work' };
const UID = '555';

const page = (opts = {}) => `
<div id="workDesc">${opts.desc ?? '请上传一份PDF报告作为附件提交。'}</div>
<form id="submitForm" method="post" action="${opts.action ?? ACTION}">
  <input type="hidden" id="userId" value="${opts.uid ?? UID}">
  <div class="questionLi" data="999">
    <h3>${opts.stem ?? '提交你的实验报告附件'}</h3>
    <textarea id="answer999" name="answer999">${opts.draft ?? ''}</textarea>
  </div>
  ${opts.extra ?? ''}
</form>`;

// 1) 合法单附件作业 → 可提交，指纹/目标/编辑器齐全
const ok = analyzeHandoff(page(), URL, work, UID);
assert.equal(ok.view.canSubmit, true, '合法作业应可提交: ' + ok.view.reason);
assert.match(ok.view.fingerprint, /^[a-f0-9]{64}$/);
assert.equal(ok.qid, '999');
assert.equal(ok.editorName, 'answer999');
assert.equal(ok.target, URL);
assert.equal(ok.action, ACTION);
assert.ok(ok.view.requirements.length >= 1);

// 2) 各类拒绝（信任边界必须挡住）
const reject = (html, url, w, uid, label) => {
  const r = analyzeHandoff(html, url, w, uid);
  assert.equal(r.view.canSubmit, false, label + ' 应被拒绝');
  assert.equal(r.view.fingerprint, '', label + ' 拒绝时不应有指纹');
};
reject(page({ desc: '本次为考试，请诚信承诺。' }), URL, work, UID, '考试文本');
reject(page({ extra: '<div class="questionLi" data="1000"><h3>第二题附件</h3><textarea id="answer1000" name="answer1000"></textarea></div>' }), URL, work, UID, '多题');
reject(page({ draft: '<iframe src="/ananas/common-modules/attachment/insertCloud.html" objectid="abc"></iframe>' }), URL, work, UID, '已有附件');
reject(page(), URL, work, '999', '账号不符');
reject(page({ action: 'https://evil.com/mooc-ans/mooc2/work/add?' + Q }), URL, work, UID, '跨域提交地址');
reject(page(), `${ORIGIN}/mooc-ans/mooc2/work/viewWork?${Q}`, work, UID, '非作答页');
reject(page({ desc: '请分别填写两份附件文件。' }), URL, work, UID, '多文件要求');
reject(page({ stem: '选择题：下列哪项正确' }), URL, work, UID, '选择题');

// 3) handoffError 携带 code
assert.equal(handoffError('NO_LOGIN', 'x').code, 'NO_LOGIN');

// 4) submitCurrentHandoff：插入校验失败 → 不提交；成功 → 提交；回执缺失 → UNCERTAIN
const mockPage = (verifyOk, postStatus) => ({
  eval: async (expr) => {
    if (expr.includes('UE.instants')) return JSON.stringify({ ok: verifyOk, chars: 100 });
    if (expr.includes('/work/validate')) return JSON.stringify({ status: 3 });
    return JSON.stringify({ ok: true, data: { status: postStatus, msg: 'success!' } });
  },
});
const handoff = { editorName: 'answer999' };
const rec = { objectid: 'obj-1' };

const good = await submitCurrentHandoff(mockPage(true, true), handoff, rec);
assert.equal(good.submitted, true);

await assert.rejects(() => submitCurrentHandoff(mockPage(false, true), handoff, rec), (e) => e.code === 'HANDOFF_UPLOAD_FAILED');
await assert.rejects(() => submitCurrentHandoff(mockPage(true, true), handoff, {}), (e) => e.code === 'HANDOFF_UPLOAD_FAILED');
await assert.rejects(() => submitCurrentHandoff(mockPage(true, false), handoff, rec), (e) => e.code === 'HANDOFF_UNCERTAIN');

console.log('handoff-check: ALL PASS');
