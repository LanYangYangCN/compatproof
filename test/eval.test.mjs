import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, validate, accepts, strictlyAccepts } from '../src/index.mjs';

const check = (schema, instance) => validate(normalize(schema).node, instance);

test('每条失败原因都带机器可读的 code，不靠匹配中文文案', () => {
  const cases = [
    [{ type: 'string' }, 1, 'type'],
    [{ const: 'a' }, 'b', 'const'],
    [{ enum: [1, 2] }, 3, 'enum'],
    [{ type: 'object', properties: { a: {} }, required: ['a'] }, {}, 'required'],
    [{ type: 'object', properties: { a: {} }, additionalProperties: false }, { b: 1 }, 'additional'],
    [{ type: 'number', minimum: 5 }, 4, 'range'],
    [{ type: 'number', maximum: 5 }, 6, 'range'],
    [{ type: 'number', exclusiveMinimum: 5 }, 5, 'range'],
    [{ type: 'number', exclusiveMaximum: 5 }, 5, 'range'],
    [{ type: 'string', minLength: 3 }, 'ab', 'length'],
    [{ type: 'string', maxLength: 1 }, 'ab', 'length'],
    [{ type: 'array', minItems: 2 }, [1], 'items-count'],
    [{ type: 'array', maxItems: 1 }, [1, 2], 'items-count'],
    [{ type: 'string', pattern: '^a+$' }, 'b', 'pattern'],
    [{ type: 'number', multipleOf: 0.5 }, 1.2, 'multipleOf'],
    [{ type: 'array', uniqueItems: true }, [1, 1], 'unique'],
    [{ type: 'array', contains: { type: 'integer' } }, ['a'], 'contains'],
    [{ type: 'object', dependentRequired: { a: ['b'] } }, { a: 1 }, 'dependent'],
    [{ type: 'string', not: { type: 'string' } }, 'x', 'not'],
  ];
  for (const [schema, instance, code] of cases) {
    const r = check(schema, instance);
    assert.equal(r.ok, false, `${JSON.stringify(schema)} 应该拒绝 ${JSON.stringify(instance)}`);
    assert.equal(r.reasons[0].code, code, `${JSON.stringify(schema)} 的首条原因 code 不对`);
  }
});

test('失败路径指到具体字段，不是笼统的根路径', () => {
  const r = check({ type: 'object', properties: { nested: { type: 'object', properties: { x: { type: 'integer' } } } } }, { nested: { x: 'no' } });
  assert.equal(r.ok, false);
  assert.equal(r.reasons[0].code, 'type');
  assert.equal(r.reasons[0].path, '/nested/x');
});

test('integer 落在 number 里；number 不落在 integer 里', () => {
  assert.equal(check({ type: 'number' }, 3).ok, true);
  assert.equal(check({ type: 'integer' }, 3.5).ok, false);
  assert.equal(check({ type: ['string', 'null'] }, null).ok, true);
});

test('字符串长度按码点算，不按 UTF-16 单元算', () => {
  // '😀' 的 length 是 2，码点是 1
  assert.equal(check({ type: 'string', maxLength: 1 }, '😀').ok, true);
  assert.equal(check({ type: 'string', maxLength: 1 }, 'ab').ok, false);
});

test('oneOf 要求恰好命中一条，anyOf 只要命中一条', () => {
  assert.equal(check({ oneOf: [{ type: 'integer' }, { type: 'number' }] }, 3).ok, false);
  assert.equal(check({ oneOf: [{ type: 'string' }, { type: 'number' }] }, 3).ok, true);
  assert.equal(check({ anyOf: [{ type: 'integer' }, { type: 'number' }] }, 3).ok, true);
});

test('if / then / else 真的被执行，不是被忽略', () => {
  const schema = {
    type: 'object',
    if: { properties: { kind: { const: 'a' } }, required: ['kind'] },
    then: { required: ['aField'] },
    else: { required: ['otherField'] },
  };
  assert.equal(check(schema, { kind: 'a', aField: 1 }).ok, true);
  assert.equal(check(schema, { kind: 'a' }).ok, false);
  assert.equal(check(schema, { otherField: 1 }).ok, true);
});

test('contains 支持 minContains / maxContains', () => {
  assert.equal(check({ type: 'array', contains: { type: 'integer' }, minContains: 2 }, [1, 'a']).ok, false);
  assert.equal(check({ type: 'array', contains: { type: 'integer' }, minContains: 2 }, [1, 2]).ok, true);
  assert.equal(check({ type: 'array', contains: { type: 'integer' }, maxContains: 1 }, [1, 2]).ok, false);
});

test('prefixItems 按位置生效', () => {
  const schema = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }] };
  assert.equal(check(schema, ['a', 1]).ok, true);
  assert.equal(check(schema, ['a', 'b']).ok, false);
});

test('未建模关键字把 strict 置 false —— 这时「接受」只是「没查到拒绝」', () => {
  const r = check({ type: 'object', unevaluatedProperties: false }, { a: 1 });
  assert.equal(r.ok, true);
  assert.equal(r.strict, false);
  assert.equal(r.reasons[0].code, 'unmodeled');
  assert.match(r.reasons[0].why, /unevaluatedProperties/);
});

test('strictlyAccepts 只在 strict 且 ok 时返回 true', () => {
  assert.equal(strictlyAccepts(normalize({ type: 'string' }).node, 'a'), true);
  assert.equal(strictlyAccepts(normalize({ type: 'object', unevaluatedProperties: false }).node, { a: 1 }), false);
  assert.equal(strictlyAccepts(normalize({ type: 'string' }).node, 1), false);
});

test('无法编译的 pattern 也降级成 loose，而不是抛异常', () => {
  const r = check({ type: 'string', pattern: '(' }, 'x');
  assert.equal(r.ok, true);
  assert.equal(r.strict, false);
  assert.equal(r.reasons[0].code, 'unmodeled');
});

test('accepts 是 ok 的别名，语义一致', () => {
  assert.equal(accepts(normalize({ type: 'string' }).node, 'a'), true);
  assert.equal(accepts(normalize({ type: 'string' }).node, 1), false);
});
