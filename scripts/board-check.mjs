import assert from 'node:assert/strict';
import { Orchestrator } from '../app/orchestrator.mjs';

const runner = Object.create(Orchestrator.prototype);
const item = (id, courseId, kind) => ({ id, courseId, kind, title: id, examId: id });
runner.board = async () => ({ items: [item('a', '1', 'work'), item('b', '1', 'task'), item('upload', '1', 'work'), item('exam', '1', 'exam'), item('other', '2', 'work')] });
runner._boardItemToWork = async (i) => ({ workId: i.id, name: i.title, kind: i.id === 'upload' ? 'attach' : 'quiz' });
runner.events = { info() {} };
runner._runAutoQueue = async () => {};

await assert.rejects(runner.autoCompleteBoardItems([]), /请先选择/u);
await assert.rejects(runner.autoCompleteBoardItems(['a', 'other']), /一次只能/u);
// 考试不再进入自动化（入场要人工验证）：即使勾选 includeExams 也只算不支持
const mixed = await runner.autoCompleteBoardItems(['a', 'exam'], { includeExams: true });
assert.deepEqual(mixed.started.map((i) => i.kind), ['work']);
assert.deepEqual(mixed.unsupported.map((i) => i.id), ['exam']);
const result = await runner.autoCompleteBoardItems(['b', 'a', 'upload', 'exam']);
assert.deepEqual(result.started.map((i) => i.id), ['b', 'a']);
assert.deepEqual(result.unsupported.map((i) => i.id), ['upload', 'exam']);
assert.equal((await runner.autoCompleteBoardItems(['exam'], { includeExams: true })).started.length, 0);
await assert.rejects(runner.autoCompleteBoardItem('missing'), /暂不支持/u);
// 批量队列：已截止（skipped）的项目要继续跑下一项，而不是停掉整个队列
{
  const q = Object.create(Orchestrator.prototype);
  q.events = { info() {}, warn() {}, error() {}, broadcast() {} };
  q.works = [{ workId: 'w1', name: 'expired' }, { workId: 'w2', name: 'ok' }];
  const seen = [];
  q.run = async (ids) => {
    seen.push(ids[0]);
    const outcome = ids[0] === 'w1' ? 'skipped' : 'done';
    return { results: [{ workId: ids[0], outcome }] };
  };
  q._autoQueue = [{ kind: 'work', workId: 'w1' }, { kind: 'work', workId: 'w2' }];
  await q._runAutoQueue();
  assert.deepEqual(seen, ['w1', 'w2'], '已截止项不应中断队列');
  assert.deepEqual(q._autoQueue, []);
}

console.log('Board checks passed: queue order, course isolation, manual routing, and expired-skip continuation.');
