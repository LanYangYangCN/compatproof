import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, verifyWitness, bestWitness, propose, sweep, sampleFor, violateFor } from '../src/index.mjs';

const n = (s) => normalize(s).node;

test('反例必须双严格复核：A 接受 + B 拒绝 + 两侧都没有未建模关键字', () => {
  const a = n({ type: 'string', enum: ['A', 'B', 'C'] });
  const b = n({ type: 'string', enum: ['A', 'B'] });
  const r = verifyWitness(a, b, 'C');
  assert.equal(r.ok, true);
  assert.equal(r.strictA, true);
  assert.equal(r.strictB, true);
  assert.equal(r.rejectedBecause[0].code, 'enum');
});

test('实例不满足 A 时不算反例', () => {
  const a = n({ type: 'string' });
  const b = n({ type: 'string', maxLength: 1 });
  const r = verifyWitness(a, b, 123);
  assert.equal(r.ok, false);
  assert.match(r.why, /反例不满足 A/);
});

test('实例被 B 接受时不算反例', () => {
  const a = n({ type: 'string' });
  const b = n({ type: 'string' });
  const r = verifyWitness(a, b, 'x');
  assert.equal(r.ok, false);
  assert.match(r.why, /反例其实被 B 接受了/);
});

test('A 侧有未建模关键字时，不能确认实例属于 A —— 一律不算反例', () => {
  const a = n({ type: 'object', properties: { k: { type: 'string' } }, unevaluatedProperties: true });
  const b = n({ type: 'object', properties: { k: { type: 'string' } }, required: ['missing'] });
  const r = verifyWitness(a, b, { k: 'x' });
  assert.equal(r.ok, false);
  assert.equal(r.strictA, false);
  assert.match(r.why, /A 侧含未建模关键字/);
});

test('B 侧有未建模关键字时，不能确认实例被 B 拒绝 —— 一律不算反例', () => {
  const a = n({ type: 'object', properties: { k: {} } });
  // B 因为 required 拒绝它，但 B 自己含未建模关键字 —— 不能拿这个「拒绝」当依据
  const b = n({ type: 'object', properties: { k: {} }, required: ['missing'], unevaluatedProperties: false });
  const r = verifyWitness(a, b, { k: 1 });
  assert.equal(r.ok, false);
  assert.match(r.why, /B 侧含未建模关键字/);
});

test('bestWitness 挑 JSON 最短的那个（同长按字典序）', () => {
  const a = n({ type: 'string' });
  const b = n({ type: 'string', maxLength: 1 });
  const found = bestWitness(a, b, ['a'.repeat(50), 'xyz', 'ab', 'abcd']);
  assert.equal(found.witness.instance, 'ab');
  assert.equal(found.witness.size, 4);
});

test('bestWitness 保留 null 实例 —— 不能把「反例是 null」当成「没有反例」', () => {
  const a = n({ type: ['string', 'null'] });
  const b = n({ type: 'string' });
  const found = bestWitness(a, b, [null, 'x']);
  assert.notEqual(found.witness, null);
  assert.equal(found.witness.instance, null);
  assert.equal(found.witness.size, 4);
});

test('bestWitness 在没有可复核反例时返回 null，并记下「有候选但没过复核」', () => {
  const a = n({ type: 'object', properties: { k: {} }, unevaluatedProperties: true });
  const b = n({ type: 'object', properties: { k: {} }, required: ['missing'] });
  const found = bestWitness(a, b, [{ k: 1 }]);
  assert.equal(found.witness, null);
  assert.notEqual(found.sawUnverified, null);
  assert.match(found.sawUnverified.why, /A 侧含未建模关键字/);
});

test('propose 定向合成：B 要求但 A 不要求的字段，去掉它', () => {
  const a = n({ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] });
  const b = n({ type: 'object', properties: { id: { type: 'string' }, traceId: { type: 'string' } }, required: ['id', 'traceId'] });
  const found = bestWitness(a, b, propose(a, b));
  assert.equal(found.witness.instance.traceId, undefined);
  assert.equal(found.witness.rejectedBecause[0].code, 'required');
});

test('propose 定向合成：B 关闭 additionalProperties 时塞一个未声明字段', () => {
  const a = n({ type: 'object', properties: { id: {} } });
  const b = n({ type: 'object', properties: { id: {} }, additionalProperties: false });
  const found = bestWitness(a, b, propose(a, b));
  assert.equal(found.witness.rejectedBecause[0].code, 'additional');
});

test('sweep 报出候选总数与截断，截断不影响包含证明本身', () => {
  const a = n({ type: 'string' });
  const b = n({ type: 'string', maxLength: 1 });
  const full = sweep(a, b, { max: 10000 });
  assert.equal(full.truncated, false);
  assert.ok(full.total >= 1);
  const cut = sweep(a, b, { max: 1 });
  assert.equal(cut.truncated, true);
  assert.equal(cut.instances.length, 1);
  assert.ok(cut.total > 1);
});

test('sampleFor / violateFor 各自找到符合语义的样本', () => {
  const s = n({ type: 'string', minLength: 2, maxLength: 4 });
  const ok = sampleFor(s);
  assert.equal(typeof ok, 'string');
  assert.ok(ok.length >= 2 && ok.length <= 4);
  const bad = violateFor(s);
  assert.notEqual(bad, undefined);
  assert.equal(verifyWitness(s, s, bad).ok, false);
});
