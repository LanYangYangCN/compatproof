// 严格验证器：比推理器强。
//
// 分工是刻意的：contain.mjs 只敢对「可推理」的关键字下结论，遇到 pattern 这类
// 能判定实例、不能判定包含的关键字就弃权；而这里负责**判一个具体实例**，
// 所以它连 pattern / multipleOf / if-then-else 都验。
// 反例必须过这一关才算数 —— 推理器可以弱，验证器不能。
//
// 每条失败都带一个机器可读的 code：结论里的「为什么破坏」不允许靠匹配中文文案
// 猜出来（那是把自己的口径错伪装成被检查对象的问题）。

import { deepEqual, jsonTypeOf } from './schema.mjs';

const MAX_REASONS = 6;

function fail(ctx, path, code, why) {
  ctx.ok = false;
  if (ctx.reasons.length < MAX_REASONS) ctx.reasons.push({ path: path || '/', code, why });
}

function loose(ctx, why) {
  ctx.strict = false;
  ctx.reasons.push({ path: '/', code: 'unmodeled', why });
}

function typeMatches(instance, types) {
  const actual = jsonTypeOf(instance);
  if (actual === 'integer' && types.includes('number')) return true;
  return types.includes(actual);
}

function compile(source) {
  try {
    return new RegExp(source, 'u');
  } catch {
    try {
      return new RegExp(source);
    } catch {
      return null;
    }
  }
}

export function validate(node, instance, path = '') {
  const ctx = { ok: true, strict: true, reasons: [] };
  walk(node, instance, path, ctx);
  return ctx;
}

function walk(node, instance, path, ctx) {
  if (!node) return;
  if (node.kind === 'true') return;
  if (node.kind === 'false') {
    fail(ctx, path, 'false-schema', '布尔 schema false 拒绝一切');
    return;
  }
  if (node.kind === 'recursive') {
    // 递归 $ref 不展开：不能声称验证通过，也不能声称失败。
    loose(ctx, `递归 $ref ${node.ref} 未展开，本次验证不算严格`);
    return;
  }
  if (node.kind !== 'schema') return;

  for (const kw of node.unvalidatable ?? []) {
    loose(ctx, `未建模关键字 ${kw}，本次验证不算严格`);
  }

  const t = jsonTypeOf(instance);

  if (node.types !== null && !typeMatches(instance, node.types)) {
    fail(ctx, path, 'type', `类型 ${t} 不在 ${node.types.join('|')} 里`);
    return;
  }

  if (node.hasConst && !deepEqual(instance, node.constValue)) {
    fail(ctx, path, 'const', `不等于 const ${JSON.stringify(node.constValue)}`);
  }
  if (node.enumValues !== null && !node.enumValues.some((v) => deepEqual(v, instance))) {
    fail(ctx, path, 'enum', `不在 enum ${JSON.stringify(node.enumValues)} 里`);
  }

  if (typeof instance === 'number') {
    if (node.minimum !== undefined) {
      if (node.exclusiveMinimum ? !(instance > node.minimum) : !(instance >= node.minimum)) {
        fail(ctx, path, 'range', `${instance} ${node.exclusiveMinimum ? '不大于' : '小于'} ${node.minimum}`);
      }
    }
    if (node.maximum !== undefined) {
      if (node.exclusiveMaximum ? !(instance < node.maximum) : !(instance <= node.maximum)) {
        fail(ctx, path, 'range', `${instance} ${node.exclusiveMaximum ? '不小于' : '大于'} ${node.maximum}`);
      }
    }
    const m = node.raw?.multipleOf;
    if (typeof m === 'number' && m > 0) {
      const q = instance / m;
      if (Math.abs(Math.round(q) - q) > 1e-9) fail(ctx, path, 'multipleOf', `${instance} 不是 ${m} 的整数倍`);
    }
  }

  if (typeof instance === 'string') {
    const len = [...instance].length;
    if (node.minLength !== undefined && len < node.minLength) fail(ctx, path, 'length', `长度 ${len} < ${node.minLength}`);
    if (node.maxLength !== undefined && len > node.maxLength) fail(ctx, path, 'length', `长度 ${len} > ${node.maxLength}`);
    const pattern = node.raw?.pattern;
    if (typeof pattern === 'string') {
      const re = compile(pattern);
      if (!re) loose(ctx, `pattern ${pattern} 无法编译`);
      else {
        re.lastIndex = 0;
        if (!re.test(instance)) fail(ctx, path, 'pattern', `不匹配 pattern ${pattern}`);
      }
    }
  }

  if (Array.isArray(instance)) {
    if (node.minItems !== undefined && instance.length < node.minItems) fail(ctx, path, 'items-count', `元素数 ${instance.length} < ${node.minItems}`);
    if (node.maxItems !== undefined && instance.length > node.maxItems) fail(ctx, path, 'items-count', `元素数 ${instance.length} > ${node.maxItems}`);

    const prefix = node.extra?.prefixItems;
    if (prefix) {
      for (let i = 0; i < Math.min(prefix.length, instance.length); i += 1) {
        walk(prefix[i], instance[i], `${path}/${i}`, ctx);
      }
    }
    if (node.items) {
      const start = prefix ? prefix.length : 0;
      for (let i = start; i < instance.length; i += 1) {
        walk(node.items, instance[i], `${path}/${i}`, ctx);
      }
    }
    if (node.raw?.uniqueItems === true) {
      outer: for (let i = 0; i < instance.length; i += 1) {
        for (let j = i + 1; j < instance.length; j += 1) {
          if (deepEqual(instance[i], instance[j])) {
            fail(ctx, path, 'unique', `uniqueItems 要求唯一，但 ${i} 与 ${j} 相等`);
            break outer;
          }
        }
      }
    }
    const contains = node.extra?.contains;
    if (contains) {
      let hits = 0;
      for (let i = 0; i < instance.length; i += 1) {
        if (validate(contains, instance[i], `${path}/${i}`).ok) hits += 1;
      }
      const minC = typeof node.raw?.minContains === 'number' ? node.raw.minContains : 1;
      const maxC = typeof node.raw?.maxContains === 'number' ? node.raw.maxContains : Infinity;
      if (hits < minC || hits > maxC) fail(ctx, path, 'contains', `contains 命中 ${hits} 个，要求 ${minC}..${maxC}`);
    }
  }

  if (t === 'object' && instance !== null && !Array.isArray(instance)) {
    const keys = Object.keys(instance);

    for (const name of node.required) {
      if (!(name in instance)) fail(ctx, path, 'required', `缺少 required 字段 ${name}`);
    }

    for (const [name, sub] of Object.entries(node.properties)) {
      if (name in instance) walk(sub, instance[name], `${path}/${name}`, ctx);
    }

    const patternProps = node.extra?.patternProperties ?? [];
    const coveredByPattern = new Set();
    for (const [reSource, sub] of patternProps) {
      const re = compile(reSource);
      if (!re) {
        loose(ctx, `patternProperties 的 ${reSource} 无法编译`);
        continue;
      }
      for (const name of keys) {
        re.lastIndex = 0;
        if (re.test(name)) {
          coveredByPattern.add(name);
          walk(sub, instance[name], `${path}/${name}`, ctx);
        }
      }
    }

    for (const name of keys) {
      if (name in node.properties) continue;
      if (coveredByPattern.has(name)) continue;
      if (node.additionalProperties === false) {
        fail(ctx, path, 'additional', `不允许出现字段 ${name}（additionalProperties: false）`);
      } else if (node.additionalProperties && typeof node.additionalProperties === 'object') {
        walk(node.additionalProperties, instance[name], `${path}/${name}`, ctx);
      }
    }

    const names = node.extra?.propertyNames;
    if (names) {
      for (const name of keys) walk(names, name, `${path}/<key:${name}>`, ctx);
    }

    const depReq = node.extra?.dependentRequired;
    if (depReq && typeof depReq === 'object') {
      for (const [name, need] of Object.entries(depReq)) {
        if (!(name in instance)) continue;
        for (const other of Array.isArray(need) ? need : []) {
          if (!(other in instance)) fail(ctx, path, 'dependent', `${name} 出现时要求 ${other} 也出现`);
        }
      }
    }

    const depSchemas = node.extra?.dependentSchemas;
    if (depSchemas) {
      for (const [name, sub] of Object.entries(depSchemas)) {
        if (name in instance) walk(sub, instance, path, ctx);
      }
    }

    const cond = node.extra?.if;
    if (cond) {
      const branch = validate(cond, instance, path).ok ? node.extra?.then : node.extra?.else;
      if (branch) walk(branch, instance, path, ctx);
    }
  }

  for (const sub of node.allOf) walk(sub, instance, path, ctx);
  if (node.anyOf.length > 0) {
    const ok = node.anyOf.some((sub) => validate(sub, instance, path).ok);
    if (!ok) fail(ctx, path, 'anyOf', `anyOf 的 ${node.anyOf.length} 个分支都不接受`);
  }
  if (node.oneOf.length > 0) {
    const hits = node.oneOf.filter((sub) => validate(sub, instance, path).ok).length;
    if (hits !== 1) fail(ctx, path, 'oneOf', `oneOf 要求恰好一个分支接受，实际 ${hits} 个`);
  }
  if (node.not && validate(node.not, instance, path).ok) {
    fail(ctx, path, 'not', '落在 not 分支里');
  }
}

// 只回一个布尔，给内部循环用。
export function accepts(node, instance) {
  return validate(node, instance).ok;
}

// 严格接受：验证过程没有任何未建模关键字，且实例真的被接受。
// 名字叫 strictlyAccepts 就回布尔 —— 回对象会让调用方写成 `if (strictlyAccepts(...))`，
// 而对象恒为真值，那是个只产绿灯的分支。
export function strictlyAccepts(node, instance) {
  const r = validate(node, instance);
  return r.ok && r.strict;
}
