import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, CLASSES, EXIT } from '../src/index.mjs';
import { runFixture, fixture } from '../examples/witnesses.mjs';

const codes = (r) => r.findings.map((f) => f.code);

// 每个夹具的期望结论都写死到「哪几条 code、哪个结论、哪个退出码」，
// 断言「非空」是没用的 —— 它连「报错报成了另一条规则」都发现不了。
const EXPECTED = {
  'enum-narrowed': ['breaking', 1, ['CP001', 'CP007']],
  'widening-safe': ['compatible', 0, ['CP002', 'CP021']],
  incomparable: ['breaking', 1, ['CP001', 'CP008', 'CP003']],
  'pattern-added': ['breaking', 1, ['CP001', 'CP020']],
  'unmodeled-superset': ['unknown', 3, ['CP004']],
  'unmodeled-subset': ['unknown', 3, ['CP005']],
  'required-added': ['breaking', 1, ['CP001', 'CP008']],
  'additional-closed': ['breaking', 1, ['CP001', 'CP009']],
  'type-narrowed': ['breaking', 1, ['CP001', 'CP010']],
  'range-tightened': ['breaking', 1, ['CP001', 'CP011']],
  'length-tightened': ['breaking', 1, ['CP001', 'CP012']],
  'property-removed-closed': ['breaking', 1, ['CP001', 'CP013']],
  'nullable-removed': ['breaking', 1, ['CP001', 'CP014']],
  'open-side': ['breaking', 1, ['CP001', 'CP010', 'CP015']],
  'unsatisfiable-side': ['breaking', 1, ['CP016', 'CP001', 'CP012']],
  'draft04-exclusive': ['unknown', 3, ['CP017']],
  'recursive-ref': ['unknown', 3, ['CP018']],
  'response-widened': ['breaking', 1, ['CP001', 'CP019']],
};

for (const [name, [verdict, exitCode, expected]] of Object.entries(EXPECTED)) {
  test(`夹具 ${name} → ${verdict} / 退出码 ${exitCode} / ${expected.join(' ')}`, () => {
    const r = runFixture(name);
    assert.equal(r.verdict, verdict);
    assert.equal(r.exitCode, exitCode);
    assert.deepEqual(codes(r), expected);
  });
}

test('结论与退出码表一一对应，没有第四种可能', () => {
  assert.deepEqual(EXIT, { compatible: 0, breaking: 1, unknown: 3 });
  for (const name of Object.keys(EXPECTED)) {
    const r = runFixture(name);
    assert.equal(r.exitCode, EXIT[r.verdict], `${name} 的退出码和结论不一致`);
  }
});

test('分类四选一，且与两个方向的状态自洽', () => {
  for (const name of Object.keys(EXPECTED)) {
    const r = runFixture(name);
    assert.ok(Object.values(CLASSES).includes(r.classification), `${name} 的分类 ${r.classification} 不在枚举里`);
    const f = r.directions.forward.status;
    const b = r.directions.backward.status;
    if (f === 'yes' && b === 'yes') assert.equal(r.classification, CLASSES.EQUIVALENT, name);
    if (f === 'yes' && b === 'no') assert.equal(r.classification, CLASSES.WIDENING, name);
    if (f === 'no' && b === 'yes') assert.equal(r.classification, CLASSES.NARROWING, name);
    if (f === 'no' && b === 'no') assert.equal(r.classification, CLASSES.INCOMPARABLE, name);
    if (f === 'unknown' || b === 'unknown') assert.equal(r.classification, CLASSES.UNKNOWN, name);
  }
});

test('角色翻转：同一个改动在请求侧兼容、在响应侧就是破坏', () => {
  const oldS = { type: 'object', properties: { s: { type: 'string', enum: ['a', 'b'] } } };
  const newS = { type: 'object', properties: { s: { type: 'string', enum: ['a', 'b', 'c'] } } };
  const req = compare({ old: oldS, new: newS, role: 'request' });
  const res = compare({ old: oldS, new: newS, role: 'response' });
  assert.equal(req.verdict, 'compatible');
  assert.equal(req.exitCode, 0);
  assert.equal(res.verdict, 'breaking');
  assert.equal(res.exitCode, 1);
  assert.deepEqual(codes(res), ['CP001', 'CP019']);
  // 请求侧那句「对 request 角色安全」也要在
  assert.ok(codes(req).includes('CP021'));
});

test('反例是对象：{instance, size, rejectedBecause}，不是裸实例', () => {
  const r = runFixture('enum-narrowed');
  assert.equal(r.witness.instance.currency, 'JPY');
  assert.equal(r.witness.size, JSON.stringify(r.witness.instance).length);
  assert.equal(r.witness.rejectedBecause[0].code, 'enum');
});

test('反例恰好是 null 时，witness 仍然非空（null 不能兼作「没有反例」的哨兵）', () => {
  const r = runFixture('nullable-removed');
  assert.notEqual(r.witness, null);
  assert.equal(r.witness.instance.nickname, null);
  assert.equal(r.verdict, 'breaking');
});

test('没有反例时 witness 是 null，两个方向都不是 no', () => {
  const r = runFixture('widening-safe');
  assert.equal(r.witness, null);
  assert.equal(r.directions.forward.status, 'yes');
});

test('旧版不可满足 → 弃权而不是「兼容」（空真不是兼容）', () => {
  const r = compare({ old: { type: 'string', minLength: 5, maxLength: 2 }, new: { type: 'string' } });
  assert.equal(r.verdict, 'unknown');
  assert.equal(r.exitCode, 3);
  assert.deepEqual(codes(r), ['CP016']);
  assert.equal(r.satisfiable.old, false);
});

test('新版不可满足 → 判破坏，并把根因排在第一条', () => {
  const r = compare({ old: { type: 'string' }, new: { type: 'string', minLength: 5, maxLength: 2 } });
  assert.equal(r.verdict, 'breaking');
  // 第一个问题就是归因：根因是「新版接受不到任何实例」，不是下游的症状
  assert.equal(codes(r)[0], 'CP016');
});

test('两个方向都成立 → equivalent，且不报任何 error', () => {
  const s = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
  const r = compare({ old: s, new: s });
  assert.equal(r.verdict, 'compatible');
  assert.equal(r.classification, 'equivalent');
  assert.deepEqual(codes(r), ['CP002']);
  assert.equal(r.findings.filter((f) => f.severity === 'error').length, 0);
});

test('分类为 incomparable 时两条破坏原因都要在（规则表工具只能报一半）', () => {
  const r = runFixture('incomparable');
  assert.equal(r.classification, 'incomparable');
  assert.ok(codes(r).includes('CP003'));
  assert.ok(codes(r).includes('CP008'));
});

test('role 只接受 request / response', () => {
  assert.throws(() => compare({ old: {}, new: {}, role: 'server' }), /role 只能是/);
});

test('缺 old 或 new 直接报错，不猜', () => {
  assert.throws(() => compare({ new: {} }), /缺少 old schema/);
  assert.throws(() => compare({ old: {} }), /缺少 new schema/);
});

test('夹具文件里的 role 会被 compare 尊重（response-widened 就是靠它）', () => {
  assert.equal(fixture('response-widened').role, 'response');
  const r = runFixture('response-widened');
  assert.equal(r.role, 'response');
});
