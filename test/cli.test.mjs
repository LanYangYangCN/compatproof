import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// bin/ 必须端到端测：库函数测试照不到参数解析层。
// 每条用例都断言到「屏幕上那一行」，不是只断言退出码。
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'bin', 'compatproof.mjs');
const FX = join(ROOT, 'examples', 'fixtures');

function cli(...args) {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('破坏 → 退出码 1，屏幕上给出反例和原因', () => {
  const r = cli('check', join(FX, 'enum-narrowed.json'));
  assert.equal(r.code, 1);
  assert.match(r.out, /结论 {4}breaking/);
  assert.match(r.out, /"currency":"JPY"/);
  assert.match(r.out, /CP007/);
  assert.equal(r.err, '');
});

test('兼容 → 退出码 0', () => {
  const r = cli('check', join(FX, 'widening-safe.json'));
  assert.equal(r.code, 0);
  assert.match(r.out, /结论 {4}compatible/);
  assert.match(r.out, /CP002/);
});

test('无法判定 → 退出码 3，且不会说「兼容」', () => {
  const r = cli('check', join(FX, 'unmodeled-superset.json'));
  assert.equal(r.code, 3);
  assert.match(r.out, /结论 {4}unknown/);
  assert.match(r.out, /CP004/);
  assert.doesNotMatch(r.out, /compatible/);
});

test('--json 输出可解析，且与文本结论一致', () => {
  const r = cli('check', join(FX, 'enum-narrowed.json'), '--json');
  assert.equal(r.code, 1);
  const doc = JSON.parse(r.out);
  assert.equal(doc.tool, 'compatproof');
  assert.equal(doc.verdict, 'breaking');
  assert.equal(doc.exitCode, 1);
  assert.equal(doc.witness.instance.currency, 'JPY');
  assert.deepEqual(doc.findings.map((f) => f.code), ['CP001', 'CP007']);
});

test('--role 覆盖夹具里写的角色', () => {
  const base = cli('check', join(FX, 'response-widened.json'));
  assert.equal(base.code, 1);
  const flipped = cli('check', join(FX, 'response-widened.json'), '--role', 'request');
  assert.equal(flipped.code, 0);
  assert.match(flipped.out, /结论 {4}compatible/);
});

test('--from / --to 读两份独立的 schema 文件', () => {
  const S = join(ROOT, 'examples', 'schemas');
  const broken = cli('check', '--from', join(S, 'order-v1.json'), '--to', join(S, 'order-v2.json'), '--json');
  assert.equal(broken.code, 1);
  const doc = JSON.parse(broken.out);
  assert.equal(doc.verdict, 'breaking');
  assert.equal(doc.witness.instance.currency, 'JPY');
  assert.deepEqual(doc.findings.map((f) => f.code), ['CP001', 'CP007']);

  // 自己和自己比一定 equivalent —— 用它证明这条路真的读到了两份文件
  const same = cli('check', '--from', join(S, 'order-v1.json'), '--to', join(S, 'order-v1.json'), '--json');
  assert.equal(same.code, 0);
  assert.equal(JSON.parse(same.out).classification, 'equivalent');
});

test('把成对文档当 schema 传 --from 会弃权，而不是假装兼容', () => {
  const r = cli('check', '--from', join(FX, 'enum-narrowed.json'), '--to', join(FX, 'enum-narrowed.json'));
  assert.equal(r.code, 3);
  assert.match(r.out, /CP004/);
});

test('rules 子命令列出全部 21 条，退出码 0', () => {
  const r = cli('rules');
  assert.equal(r.code, 0);
  assert.match(r.out, /21 条规则/);
  for (let i = 1; i <= 21; i += 1) {
    assert.match(r.out, new RegExp(`CP0${String(i).padStart(2, '0')}`), `缺少 CP0${i}`);
  }
});

test('--help 与 --version 都走退出码 0', () => {
  assert.equal(cli('--help').code, 0);
  assert.match(cli('--help').out, /用法/);
  assert.equal(cli('--version').code, 0);
  assert.match(cli('--version').out, /^compatproof \d+\.\d+\.\d+/);
});

test('用法错误一律退出码 2，且原因写在 stderr', () => {
  const cases = [
    [[], /缺少命令/],
    [['nope'], /未知命令 nope/],
    [['check'], /需要成对文档/],
    [['check', '--from', join(FX, 'enum-narrowed.json')], /同时给 --from 与 --to/],
    [['check', join(FX, 'enum-narrowed.json'), '--from', 'x'], /只能用一种/],
    [['check', join(FX, 'enum-narrowed.json'), '--bogus'], /未知选项 --bogus/],
    [['check', join(FX, 'enum-narrowed.json'), '--role', 'server'], /--role 只能是/],
    [['check', join(FX, 'enum-narrowed.json'), '--sweep-max', '0'], /正整数/],
  ];
  for (const [args, re] of cases) {
    const r = cli(...args);
    assert.equal(r.code, 2, `${args.join(' ')} 的退出码不对`);
    assert.match(r.err, re);
    assert.equal(r.out, '');
  }
});

test('读不到文件 / 不是 JSON 都是退出码 2，不是 1', () => {
  const missing = cli('check', join(FX, 'no-such-fixture.json'));
  assert.equal(missing.code, 2);
  assert.match(missing.err, /读不了/);

  const bad = cli('check', join(ROOT, 'package.json'));
  assert.equal(bad.code, 2);
  assert.match(bad.err, /缺少 old 字段/);
});

test('--sweep-max 1 仍然能判定（截断只削弱自检，不影响证明）', () => {
  const r = cli('check', join(FX, 'enum-narrowed.json'), '--sweep-max', '1');
  assert.equal(r.code, 1);
  assert.match(r.out, /"currency":"JPY"/);
});
