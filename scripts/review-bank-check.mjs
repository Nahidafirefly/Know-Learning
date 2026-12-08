import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createReviewBank } from '../app/review-bank.mjs';
import { parseDocx, readZipFile } from '../engine/docgen.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'know-review-bank-'));
const dataDir = path.join(root, 'local');
const outDir = path.join(root, 'export');
const bank = createReviewBank({ dataDir });
const otherInstance = createReviewBank({ dataDir });
const work = {
  platform: 'cx', courseId: 'internal-course-id', courseName: '课程 <甲>',
  workId: 'internal-work-id', workName: '期中练习',
  account: 'PRIVATE_ACCOUNT',
};
const first = {
  qid: 'PRIVATE_QUESTION_ID', stem: '什么是函数？', type: 'single',
  opts: [{ key: 'PRIVATE_OPTION_ID', text: '映射', correct: 'PRIVATE_CORRECT' }, { key: 'B', text: '向量' }],
  answer: 'PRIVATE_ANSWER', analysis: 'PRIVATE_ANALYSIS', raw: { sessionToken: 'PRIVATE_TOKEN' },
};
const second = { stem: '请完成填空：____', type: 'blank', blanks: 1, raw: { chapter: { title: '数列' } } };
const verifyPython = process.env.REVIEW_BANK_VERIFY_PYTHON;
try {
  assert.deepEqual(await bank.courses('cx'), []);
  assert.equal(await bank.record({ ...work, questions: [{ answer: 'PRIVATE_NO_STEM' }] }), null);
  await Promise.all([
    bank.record({ ...work, questions: [first, first, second] }),
    otherInstance.record({ ...work, questions: [{ ...first, knowledgePoint: '函数' }, { stem: '未提供分组的问题' }] }),
    bank.record({ ...work, workId: 'internal-other-work-id', workName: '课后作业', knowledgePoint: '复习章', questions: [first] }),
    bank.record({ ...work, platform: 'ityxb', courseName: '不应在导出出现', questions: [{ stem: '另一平台的题' }] }),
    bank.record({ ...work, courseId: 'another-course-id', courseName: '不应在导出出现', questions: [{ stem: '另一门课程的题' }] }),
  ]);
  const oldCourse = (await bank.courses('cx')).find((course) => course.courseId === work.courseId);
  assert.equal(oldCourse.workCount, 2);
  assert.equal(oldCourse.questionCount, 4);
  assert.deepEqual(await bank.record({ ...work, questions: [first] }), oldCourse);
  assert.equal((await otherInstance.courses('ityxb'))[0].questionCount, 1);

  const missingIds = { platform: 'yiban', courseName: '本地课程', workName: '单次作业', questions: ['练习题'] };
  const localCourse = await bank.record(missingIds);
  assert.equal((await otherInstance.record(missingIds)).courseId, localCourse.courseId);
  assert.equal((await bank.courses('yiban'))[0].questionCount, 1);

  const storage = await readFile(path.join(dataDir, 'review-bank.json'), 'utf8');
  assert.doesNotMatch(storage, /PRIVATE_|\"raw\"|\"answer\"/);
  assert.deepEqual(await readdir(dataDir), ['review-bank.json']);

  const steps = [];
  await assert.rejects(bank.exportCourse({ platform: 'cx', courseId: 'missing', outDir }), /找不到/);
  await assert.rejects(bank.exportCourse({ ...work, outDir, limit: 0 }), /正整数/);
  const exported = await otherInstance.exportCourse({ ...work, outDir, onProgress: (event) => steps.push(event) });
  assert.match(exported.filename, /\.docx$/);
  assert.equal(exported.filePath, path.join(outDir, exported.filename));
  assert.equal(exported.questionCount, 4);
  assert.equal(exported.workCount, 2);
  assert.deepEqual(steps.map(({ phase, done, total }) => [phase, done, total]), [['render', 0, 1], ['done', 1, 1]]);
  assert.deepEqual(await readdir(outDir), [exported.filename]);

  const doc = parseDocx(exported.filePath);
  assert.equal(doc.paragraphs[0].style, 'Title');
  assert.deepEqual(new Set(doc.paragraphs.filter((p) => p.style === 'Heading 1').map((p) => p.text)),
    new Set(['函数', '数列', '复习章', '待归纳']));
  assert.match(doc.text, /课程 <甲> · 课程复习题库/);
  assert.match(doc.text, /A\. 映射/);
  assert.match(doc.text, /填空数：1/);
  assert.match(doc.text, /来源：课程 <甲> \/ 期中练习/);
  assert.match(doc.text, /来源：课程 <甲> \/ 课后作业/);
  const entries = readZipFile(exported.filePath);
  for (const entry of entries.filter((item) => !item.isDir)) {
    assert.doesNotMatch(entry.data.toString('utf8'), /PRIVATE_|internal-|another-course-id|不应在导出出现|TargetMode="External"/);
  }
  assert.ok(!entries.some(({ name }) => name.startsWith('word/media/')));

  const limited = await bank.exportCourse({ ...work, outDir, limit: 1 });
  assert.notEqual(limited.filePath, exported.filePath);
  assert.equal(limited.questionCount, 1);
  assert.equal(limited.workCount, 1);
  assert.deepEqual(await readdir(outDir).then((files) => files.sort()), [exported.filename, limited.filename].sort());
  if (verifyPython) {
    const { execFileSync } = await import('node:child_process');
    execFileSync(verifyPython, ['-c', [
      'import sys', 'from docx import Document', 'doc = Document(sys.argv[1])',
      'assert doc.paragraphs[0].style.name == "Title"',
      'assert len([p for p in doc.paragraphs if p.style.name == "Heading 1"]) == 4',
      'assert len([p for p in doc.paragraphs if "来源：" in p.text]) == 4',
    ].join('\n'), exported.filePath], { stdio: 'inherit' });
  }

  await Promise.all([bank.record({ ...work, questions: ['清除排队中的记录'] }), otherInstance.clear()]);
  assert.deepEqual(await bank.courses('cx'), []);
  assert.deepEqual(await bank.courses('ityxb'), []);
  assert.deepEqual(await readdir(dataDir), []);
  await bank.clear();
  console.log('Review bank checks passed: persistence, deduplication, grouping, privacy, DOCX structure and clearing.');
} finally {
  await rm(root, { recursive: true, force: true });
}
