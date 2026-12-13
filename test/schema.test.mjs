import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalize,
  isSatisfiable,
  appliesTo,
  collect,
  jsonTypeOf,
  SchemaError,
  blankNode,
} from '../src/index.mjs';

test('归一化保留原始 schema，供只能验实例的关键字使用', () => {
  const { node } = normalize({ type: 'string', pattern: '^a$', multipleOf: 3, uniqueItems: true });
  assert.equal(node.raw.pattern, '^a$');
  assert.equal(node.raw.multipleOf, 3);
  assert.equal(node.raw.uniqueItems, true);
  assert.equal(node.kind, 'schema');
});

test('nullable: true 展开成类型并集含 null，并留一条备注', () => {
  const { node } = normalize({ type: 'string', nullable: true });
  assert.deepEqual(node.types, ['string', 'null']);
  assert.equal(node.notes.length, 1);
  assert.match(node.notes[0], /nullable/);
});

test('$ref 与兄弟关键字合并成 allOf，而不是互相覆盖', () => {
  const { node } = normalize({
    $ref: '#/$defs/S',
    minLength: 3,
    $defs: { S: { type: 'string', maxLength: 9 } },
  });
  assert.equal(node.types[0], 'string');
  assert.equal(node.maxLength, 9);
  assert.equal(node.allOf.length, 1);
  assert.equal(node.allOf[0].minLength, 3);
});

test('递归 $ref 归成 recursive 节点，collect 能报出来', () => {
  const doc = {
    $ref: '#/$defs/N',
    $defs: { N: { type: 'object', properties: { next: { $ref: '#/$defs/N' } } } },
  };
  const { node, recursive } = normalize(doc);
  assert.equal(node.kind, 'schema');
  assert.equal(recursive.length, 1);
  assert.equal(recursive[0].ref, '#/$defs/N');
});

test('draft-04 布尔型 exclusiveMinimum 进 blocking，不是静默忽略', () => {
  const { node, blocking } = normalize({ type: 'number', minimum: 0, exclusiveMinimum: true });
  assert.equal(blocking.length, 1);
  assert.match(blocking[0].keyword, /布尔形态/);
  assert.equal(node.minimum, 0);
  // 数字形态才是 2020-12 的语义：exclusiveMinimum 自己带边界值
  const { node: n2, blocking: b2 } = normalize({ type: 'number', exclusiveMinimum: 0 });
  assert.equal(b2.length, 0);
  assert.equal(n2.minimum, 0);
  assert.equal(n2.exclusiveMinimum, true);
});

test('空真检测：不可满足的 schema 必须被认出来', () => {
  const bad = [
    [false, /false/],
    [{ type: [] }, /type 为空数组/],
    [{ enum: [] }, /enum/],
    [{ type: 'string', enum: [1, 2] }, /enum/],
    [{ type: 'integer', minimum: 5, maximum: 2 }, /下界大于上界/],
    [{ type: 'object', required: ['a'], additionalProperties: false, properties: {} }, /又禁止它出现/],
    [{ allOf: [{ type: 'string' }, { type: 'number' }] }, /交集为空/],
    [{ not: true }, /not: true/],
  ];
  for (const [doc, re] of bad) {
    const r = isSatisfiable(normalize(doc).node);
    assert.equal(r.ok, false, `${JSON.stringify(doc)} 应该不可满足`);
    assert.match(r.reason, re);
  }
});

test('可满足的 schema 不会被误判成空真', () => {
  const good = [true, { type: 'string' }, { enum: [1] }, { type: 'integer', minimum: 2, maximum: 5 }];
  for (const doc of good) {
    const r = isSatisfiable(normalize(doc).node);
    assert.equal(r.ok, true, `${JSON.stringify(doc)} 应该可满足`);
  }
});

test('关键字适用类型：不适用即空真', () => {
  assert.equal(appliesTo('minLength', ['string']), true);
  assert.equal(appliesTo('minLength', ['number']), false);
  assert.equal(appliesTo('minLength', null), true); // 没声明类型 → 可能适用
  assert.equal(appliesTo('minItems', ['array']), true);
  assert.equal(appliesTo('required', ['object']), true);
  assert.equal(appliesTo('required', ['string']), false);
});

test('未建模关键字既进 ignored 也进 unvalidatable，不许悄悄丢掉', () => {
  const { node, ignored } = normalize({ type: 'object', unevaluatedProperties: false });
  assert.deepEqual(node.unvalidatable, ['unevaluatedProperties']);
  assert.equal(ignored.length, 1);
  assert.equal(ignored[0].keyword, 'unevaluatedProperties');
});

test('三种特殊 kind 与普通 schema 同构（字段集合一致）', () => {
  const shape = Object.keys(blankNode()).sort();
  for (const doc of [true, false]) {
    const { node } = normalize(doc);
    assert.deepEqual(Object.keys(node).sort(), shape, `${JSON.stringify(doc)} 的字段集合不一致`);
  }
  const rec = normalize({ $ref: '#/$defs/N', $defs: { N: { $ref: '#/$defs/N' } } }).node;
  assert.equal(rec.kind, 'recursive');
  assert.deepEqual(Object.keys(rec).sort(), shape);
});

test('非法 schema 抛 SchemaError 并带位置', () => {
  assert.throws(() => normalize({ type: 'strng' }), (e) => e instanceof SchemaError && /type/.test(e.where));
  assert.throws(() => normalize({ $ref: 'http://x/y.json' }), SchemaError);
  assert.throws(() => normalize({ $ref: '#/$defs/nope' }), SchemaError);
});

test('jsonTypeOf 区分 integer 与 number，且 null 不是 object', () => {
  assert.equal(jsonTypeOf(1), 'integer');
  assert.equal(jsonTypeOf(1.5), 'number');
  assert.equal(jsonTypeOf(null), 'null');
  assert.equal(jsonTypeOf([]), 'array');
  assert.equal(jsonTypeOf({}), 'object');
});
