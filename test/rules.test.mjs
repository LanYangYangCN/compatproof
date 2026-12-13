import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { RULES, SEVERITIES, rule, finding } from '../src/index.mjs';
import { runAllWitnesses, witnessTable, mutationWitnesses, audit, fixtureWitnesses } from '../examples/witnesses.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const srcText = readdirSync(SRC)
  .filter((f) => f.endsWith('.mjs') && f !== 'rules.mjs')
  .map((f) => readFileSync(join(SRC, f), 'utf8'))
  .join('\n');

test('规则编号连续且不重复', () => {
  const codes = RULES.map((r) => r.code);
  assert.equal(new Set(codes).size, codes.length, '有重复编号');
  codes.forEach((c, i) => assert.equal(c, `CP${String(i + 1).padStart(3, '0')}`));
});

test('每条规则都有 severity / title / detail / witness，且 severity 在枚举里', () => {
  for (const r of RULES) {
    assert.ok(SEVERITIES.includes(r.severity), `${r.code} 的 severity ${r.severity} 不在枚举里`);
    assert.equal(typeof r.title, 'string');
    assert.ok(r.title.length > 0, `${r.code} 缺 title`);
    assert.ok(r.detail.length > 0, `${r.code} 缺 detail`);
    assert.match(String(r.witness), /^(fixture|mutation):/, `${r.code} 的 witness 格式不对`);
  }
});

test('每条规则在 src/ 里都有发射点（不是僵尸规则）', () => {
  // 只在规则表里出现的编号等于「声明了但没人会报」—— 那比没有规则更糟。
  const missing = RULES.filter((r) => !srcText.includes(r.code)).map((r) => r.code);
  assert.deepEqual(missing, [], `这些规则在规则表之外没有任何发射点：${missing.join(' ')}`);
});

test('fixture 见证全部真的触发（20 条），一条不落', () => {
  const rows = runAllWitnesses();
  assert.equal(rows.length, witnessTable().filter((r) => r.kind === 'fixture').length);
  assert.equal(rows.length, 20);
  const dead = rows.filter((r) => !r.emitted).map((r) => `${r.code}@${r.fixture}`);
  assert.deepEqual(dead, [], `这些见证跑了但没触发：${dead.join(' ')}`);
});

test('夹具集合与规则表互相覆盖：无孤儿、无缺失、无漏登记', () => {
  const a = audit();
  assert.deepEqual(a.orphanFixtures, []);
  assert.deepEqual(a.missingFixtures, []);
  assert.deepEqual(a.noWitness, []);
  assert.deepEqual(a.badKind, []);
});

test('只靠变异触发的规则被显式标成 mutation:，不假装能跑', () => {
  const m = mutationWitnesses();
  assert.deepEqual(m.map((x) => x.code), ['CP006']);
  assert.equal(m[0].name, 'prover-skips-maxlength');
  // 它必须真的存在于 src/ 里，而不是一条写在表上的愿望
  assert.match(srcText, /CP006/);
});

test('同一夹具可以见证多条规则，但每条规则只能有一个见证', () => {
  const byCode = new Map();
  for (const r of RULES) {
    assert.equal(byCode.has(r.code), false);
    byCode.set(r.code, r.witness);
  }
  const enumNarrowed = RULES.filter((r) => r.witness === 'fixture:enum-narrowed').map((r) => r.code);
  assert.deepEqual(enumNarrowed, ['CP001', 'CP007']);
});

test('rule() 未知名即抛错，不返回 undefined', () => {
  assert.throws(() => rule('CP999'), /未知规则/);
  assert.equal(rule('CP001').severity, 'error');
});

test('finding() 从规则表继承 severity 与 title，detail 可覆盖', () => {
  const f = finding('CP001');
  assert.equal(f.severity, 'error');
  assert.equal(f.title, rule('CP001').title);
  assert.equal(f.detail, rule('CP001').detail);
  const g = finding('CP001', '自定义原因');
  assert.equal(g.detail, '自定义原因');
  assert.equal(g.code, 'CP001');
});

test('severity 分布合理：破坏类必须是 error，弃权类必须是 abstain', () => {
  for (const code of ['CP001', 'CP003', 'CP007', 'CP008', 'CP009', 'CP010', 'CP011', 'CP012', 'CP013', 'CP014', 'CP019', 'CP020']) {
    assert.equal(rule(code).severity, 'error', `${code} 应该阻断`);
  }
  for (const code of ['CP004', 'CP005', 'CP017', 'CP018']) {
    assert.equal(rule(code).severity, 'abstain', `${code} 应该是弃权`);
  }
  assert.equal(rule('CP006').severity, 'warn');
  assert.equal(rule('CP016').severity, 'warn');
});

test('fixtureWitnesses 的键就是磁盘上的夹具名，没有拼写漂移', () => {
  const onDisk = new Set(readdirSync(join(ROOT, 'examples', 'fixtures')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)));
  assert.deepEqual([...fixtureWitnesses().keys()].sort(), [...onDisk].sort());
});
