import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, contains, implies } from '../src/index.mjs';

const n = (s) => normalize(s).node;
const fwd = (a, b) => contains(n(a), n(b));

test('integer ⊆ number，反过来不成立', () => {
  assert.equal(fwd({ type: 'integer' }, { type: 'number' }).status, 'yes');
  assert.equal(fwd({ type: 'number' }, { type: 'integer' }).status, 'no');
  assert.equal(fwd({ type: ['string', 'integer'] }, { type: ['string', 'number'] }).status, 'yes');
});

test('区间：更紧的包含更松的；开区间与闭区间不能混为一谈', () => {
  assert.equal(fwd({ type: 'number', minimum: 5 }, { type: 'number', minimum: 0 }).status, 'yes');
  assert.equal(fwd({ type: 'number', minimum: 0 }, { type: 'number', minimum: 5 }).status, 'no');
  // [5,∞) 不含 5，所以不在 [5,∞) 里 —— 开下界 5 比闭下界 5 更小
  assert.equal(fwd({ type: 'number', exclusiveMinimum: 5 }, { type: 'number', minimum: 5 }).status, 'yes');
  assert.equal(fwd({ type: 'number', minimum: 5 }, { type: 'number', exclusiveMinimum: 5 }).status, 'no');
  assert.equal(fwd({ type: 'number', maximum: 9 }, { type: 'number', maximum: 9 }).status, 'yes');
});

test('长度区间同理', () => {
  assert.equal(fwd({ type: 'string', maxLength: 8 }, { type: 'string', maxLength: 64 }).status, 'yes');
  assert.equal(fwd({ type: 'string', maxLength: 64 }, { type: 'string', maxLength: 8 }).status, 'no');
  assert.equal(fwd({ type: 'array', minItems: 3 }, { type: 'array', minItems: 0 }).status, 'yes');
});

test('方向不对称：A 侧未建模关键字可以安静忽略', () => {
  // A 侧有 patternProperties → A 只会更小，不影响 A ⊆ B
  const a = { type: 'object', properties: { id: { type: 'integer' } }, patternProperties: { '^x': { type: 'string' } } };
  const r = fwd(a, { type: 'object', properties: { id: { type: 'integer' } } });
  assert.equal(r.status, 'yes');
});

test('方向不对称：B 侧未建模关键字必须弃权', () => {
  const b = { type: 'object', properties: { id: { type: 'integer' } }, patternProperties: { '^x': { type: 'string' } } };
  const r = fwd({ type: 'object', properties: { id: { type: 'integer' } } }, b);
  assert.equal(r.status, 'unknown');
  assert.ok(r.blocked.length > 0);
  assert.equal(r.blocked[0].keyword, 'patternProperties');
});

test('B 的 anyOf 一条都不被蕴含时是 unknown，不是 no', () => {
  // A 的实例可能分散在多个分支里 —— 「没有单条分支被蕴含」推不出「A 不被包含」
  const r = fwd({ type: ['string', 'number'] }, { anyOf: [{ type: 'string' }, { type: 'number' }] });
  assert.equal(r.status, 'unknown');
  assert.match(r.why, /分散/);
});

test('A 的 anyOf 要求每个分支都被包含', () => {
  assert.equal(fwd({ anyOf: [{ type: 'integer' }, { type: 'string' }] }, { type: ['string', 'number'] }).status, 'yes');
  assert.equal(fwd({ anyOf: [{ type: 'integer' }, { type: 'string' }] }, { type: 'string' }).status, 'no');
});

test('B 的 oneOf：只有「其余分支类型不相交」才敢说 yes', () => {
  assert.equal(fwd({ type: 'string' }, { oneOf: [{ type: 'string' }] }).status, 'yes');
  // 其余分支是 number，与 string 类型不相交 → 每个 string 只命中一条
  assert.equal(fwd({ type: 'string' }, { oneOf: [{ type: 'string' }, { type: 'number' }] }).status, 'yes');
  // 其余分支是 integer，与 number 有交 → 整数会同时命中两条，无法确定
  assert.equal(fwd({ type: 'number' }, { oneOf: [{ type: 'number' }, { type: 'integer' }] }).status, 'unknown');
});

test('B 的 oneOf：两条分支同时被蕴含时判否（A 的实例会命中多条）', () => {
  // 每个 integer 都同时满足 integer 与 number 两条分支 → oneOf 必然拒绝
  const r = fwd({ type: 'integer' }, { oneOf: [{ type: 'integer' }, { type: 'number' }] });
  assert.equal(r.status, 'no');
  assert.match(r.why, /同时命中/);
});

test('B 有 not → 弃权；A 有 not → 也弃权（不知道 A 是否为空）', () => {
  assert.equal(fwd({ type: 'string' }, { type: 'string', not: { enum: ['x'] } }).status, 'unknown');
  assert.equal(fwd({ type: 'string', not: { enum: ['x'] } }, { type: 'string' }).status, 'unknown');
});

test('required：B 要求更多字段就判否，并说清缺哪个', () => {
  const r = fwd({ type: 'object', properties: { a: {} } }, { type: 'object', properties: { a: {}, b: {} }, required: ['b'] });
  assert.equal(r.status, 'no');
  assert.match(r.why, /b/);
});

test('additionalProperties 交叉：A 开放、B 关闭 → 判否', () => {
  const r = fwd({ type: 'object', properties: { a: {} } }, { type: 'object', properties: { a: {} }, additionalProperties: false });
  assert.equal(r.status, 'no');
  assert.match(r.why, /additionalProperties|未声明/);
});

test('additionalProperties 交叉：B 开放、A 关闭 → 成立（A 更严）', () => {
  const r = fwd({ type: 'object', properties: { a: {} }, additionalProperties: false }, { type: 'object', properties: { a: {} } });
  assert.equal(r.status, 'yes');
});

test('B 的 allOf 每一条都要被蕴含', () => {
  const b = { allOf: [{ type: 'number', minimum: 0 }, { type: 'number', maximum: 10 }] };
  assert.equal(fwd({ type: 'number', minimum: 2, maximum: 8 }, b).status, 'yes');
  assert.equal(fwd({ type: 'number', minimum: 2, maximum: 12 }, b).status, 'no');
});

test('A 是 true 而 B 有约束 → 判否；B 是 true → 恒成立', () => {
  assert.equal(fwd(true, { type: 'string' }).status, 'no');
  assert.equal(fwd({ type: 'string' }, true).status, 'yes');
  assert.equal(fwd(true, true).status, 'yes');
});

test('A 不可满足 → 空真成立，并打 vacuous 标记', () => {
  const r = fwd({ type: 'string', minLength: 5, maxLength: 2 }, { type: 'string' });
  assert.equal(r.status, 'yes');
  assert.equal(r.vacuous, true);
});

test('枚举：B 的 enum 必须是 A 的 enum 的超集', () => {
  assert.equal(fwd({ enum: ['a', 'b'] }, { enum: ['a', 'b', 'c'] }).status, 'yes');
  assert.equal(fwd({ enum: ['a', 'b'] }, { enum: ['a'] }).status, 'no');
  assert.equal(fwd({ const: 'a' }, { enum: ['a', 'b'] }).status, 'yes');
  assert.equal(fwd({ enum: ['a', 'b'] }, { const: 'a' }).status, 'no');
});

test('证明过程非空且可逐行核对', () => {
  const r = fwd({ type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, { type: 'object', properties: { id: { type: 'string' } } });
  assert.equal(r.status, 'yes');
  assert.ok(r.trace.length >= 2);
  assert.ok(r.trace.some((t) => t.includes('type')));
});

test('implies 与 contains 是同一套判定（contains 只是取 .status）', () => {
  const a = n({ type: 'string' });
  const b = n({ type: 'string', maxLength: 3 });
  assert.equal(implies(a, b).status, contains(a, b).status);
});
