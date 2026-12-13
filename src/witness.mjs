// 反例的两个来源，刻意分开写：
//
//   propose()  —— 定向合成：照着 B 里「A 没蕴含的那条约束」造一个实例，短、可读。
//   sweep()    —— 系统枚举：把两侧所有关键字的边界值单点扫一遍，机械、覆盖面广。
//
// 两个函数都会产出候选，但**候选不算反例**。必须过 verifyWitness：
// 在 A 上严格接受、在 B 上严格拒绝。推理器可以弱，验证器不能 —— 这一关是
// 整个项目「说破坏就必须给得出反例」的兑现处。

import { validate } from './eval.mjs';
import { deepEqual, jsonTypeOf, blankNode } from './schema.mjs';
import { effTypes, propsOf, requiredOf } from './contain.mjs';

const GENERIC = [null, true, false, 0, 1, -1, 1.5, '', 'a', 'aa', 'aaaa', 'aaaaa', [], [null], {}, { x: 1 }];

function push(out, v) {
  if (out.some((w) => deepEqual(w, v))) return;
  out.push(v);
}

// 一份「候选值池」：两侧声明的边界值 + 通用值 + 递归构造的对象。
export function poolFor(node, depth = 0) {
  const out = [];
  if (!node) {
    for (const v of GENERIC) push(out, v);
    return out;
  }
  if (node.kind === 'false') {
    for (const v of GENERIC) push(out, v);
    return out;
  }
  if (node.kind !== 'schema') {
    for (const v of GENERIC) push(out, v);
    return out;
  }

  if (node.hasConst) push(out, node.constValue);
  if (node.enumValues !== null) for (const v of node.enumValues) push(out, v);

  const types = effTypes(node) ?? ['null', 'boolean', 'object', 'array', 'number', 'string'];

  for (const t of types) {
    if (t === 'null') push(out, null);
    if (t === 'boolean') {
      push(out, true);
      push(out, false);
    }
    if (t === 'number' || t === 'integer') {
      const step = t === 'integer' ? 1 : 0.5;
      for (const v of [0, 1, -1, 2, 100, -100]) push(out, t === 'integer' ? v : v + step);
      if (node.minimum !== undefined) {
        push(out, node.minimum);
        push(out, node.minimum - step);
        push(out, node.minimum + step);
      }
      if (node.maximum !== undefined) {
        push(out, node.maximum);
        push(out, node.maximum + step);
        push(out, node.maximum - step);
      }
    }
    if (t === 'string') {
      const minL = node.minLength ?? 0;
      const maxL = node.maxLength ?? 5;
      for (const n of [0, 1, minL, Math.max(0, minL - 1), maxL, maxL + 1, 8]) {
        if (n >= 0) push(out, 'a'.repeat(n));
      }
      push(out, 'x');
      push(out, 'Z');
    }
    if (t === 'array') {
      const minI = node.minItems ?? 0;
      const maxI = node.maxItems ?? 2;
      const elem = node.items ? sampleFor(node.items, depth + 1) : 0;
      push(out, []);
      push(out, [elem]);
      if (minI > 1) push(out, Array.from({ length: minI }, () => elem));
      push(out, Array.from({ length: Math.min(maxI + 1, 6) }, () => elem));
    }
    if (t === 'object') {
      if (depth > 2) {
        push(out, {});
        continue;
      }
      const props = propsOf(node);
      const req = requiredOf(node);
      const minimal = {};
      for (const name of req) {
        const sub = props.get(name);
        minimal[name] = sub ? sampleFor(sub, depth + 1) : 0;
      }
      push(out, minimal);
      push(out, {});
      for (const [name, sub] of props) {
        push(out, { ...minimal, [name]: sampleFor(sub, depth + 1) });
        push(out, { ...minimal, [name]: violateFor(sub, depth + 1) });
      }
      push(out, { ...minimal, __extra__: 1 });
      push(out, { ...minimal, __extra__: 'x' });
      // 缺一个必填字段
      for (const name of req) {
        const copy = { ...minimal };
        delete copy[name];
        push(out, copy);
      }
    }
  }

  for (const v of GENERIC) push(out, v);
  return out;
}

// 找一个「被 node 接受」的值；找不到就返回 undefined。
export function sampleFor(node, depth = 0) {
  const pool = poolFor(node, depth);
  for (const v of pool) {
    if (validate(node, v).ok) return v;
  }
  return undefined;
}

// 找一个「被 node 拒绝」的值。
export function violateFor(node, depth = 0) {
  const pool = poolFor(node, depth);
  for (const v of pool) {
    if (!validate(node, v).ok) return v;
  }
  return undefined;
}

function sizeOf(v) {
  return JSON.stringify(v).length;
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const v of list) {
    const k = JSON.stringify(v);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

// 定向合成：照着 B 的每条约束造一个「可能违反它」的实例。
export function propose(a, b) {
  const out = [];
  const base = sampleFor(a);
  if (base !== undefined) push(out, base);

  const bProps = propsOf(b);
  const aProps = propsOf(a);
  const aReq = requiredOf(a);
  const aBase = base !== undefined && jsonTypeOf(base) === 'object' ? base : {};

  // B 要求但 A 不要求的字段：去掉它
  for (const name of b.required) {
    if (aReq.has(name)) continue;
    const copy = { ...aBase };
    delete copy[name];
    push(out, copy);
  }

  // B 对某字段的约束更紧：把该字段换成一个 A 接受、B 拒绝的值
  for (const [name, bSub] of bProps) {
    const aSub = aProps.get(name);
    if (aSub) {
      for (const v of poolFor(aSub)) {
        if (validate(aSub, v).ok && !validate(bSub, v).ok) {
          push(out, { ...aBase, [name]: v });
        }
      }
    } else {
      for (const v of poolFor(bSub)) {
        if (!validate(bSub, v).ok) push(out, { ...aBase, [name]: v });
      }
    }
  }

  // B 禁止未声明字段：加一个
  const bAdd = b.additionalProperties;
  if (bAdd === false) {
    push(out, { ...aBase, __extra__: 1 });
    push(out, { ...aBase, __extra__: 'x' });
  } else if (bAdd && typeof bAdd === 'object') {
    const bad = violateFor(bAdd);
    if (bad !== undefined) push(out, { ...aBase, __extra__: bad });
  }

  // B 的类型更窄：直接换类型
  const aTypes = effTypes(a);
  const bTypes = effTypes(b);
  if (bTypes !== null) {
    for (const t of aTypes ?? ['null', 'boolean', 'object', 'array', 'number', 'string']) {
      if (bTypes.includes(t) || (t === 'integer' && bTypes.includes('number'))) continue;
      const sample = sampleFor({ ...blankLike(a), types: [t] });
      if (sample !== undefined) push(out, sample);
    }
  }

  // 标量场景：B 的边界值本身往往就是反例
  for (const v of poolFor(b)) push(out, v);

  return dedupe(out);
}

// 「只留类型、丢掉一切约束」的骨架，用来给某个类型找样本。
function blankLike(node) {
  return blankNode(node.where);
}

// 系统枚举：两侧关键字的边界值单点扫一遍。
export function sweep(a, b, { max = 20000 } = {}) {
  const out = [];
  const aProps = propsOf(a);
  const bProps = propsOf(b);
  const names = [...new Set([...aProps.keys(), ...bProps.keys()])].sort();

  const base = sampleFor(a);
  const baseObj = base !== undefined && jsonTypeOf(base) === 'object' && !Array.isArray(base) ? base : {};
  push(out, baseObj);

  for (const name of names) {
    const pools = [aProps.get(name), bProps.get(name)].filter(Boolean).flatMap((n) => poolFor(n));
    for (const v of pools) push(out, { ...baseObj, [name]: v });
  }

  // 非对象侧的边界：类型、数值、长度都扫一遍
  for (const v of poolFor(a)) push(out, v);
  for (const v of poolFor(b)) push(out, v);

  const truncated = out.length > max;
  return { instances: out.slice(0, max), truncated, total: out.length };
}

// 反例复核：在 A 上严格接受、在 B 上严格拒绝，两个方向都要严格。
export function verifyWitness(a, b, instance) {
  const ra = validate(a, instance);
  const rb = validate(b, instance);
  const inA = ra.ok;
  const inB = rb.ok;
  if (!inA) return { ok: false, why: `反例不满足 A：${ra.reasons[0]?.why ?? '未知原因'}`, strictA: ra.strict, strictB: rb.strict };
  if (!ra.strict) return { ok: false, why: 'A 侧含未建模关键字，无法确认这个实例真的属于 A', strictA: false, strictB: rb.strict };
  if (inB) return { ok: false, why: '反例其实被 B 接受了', strictA: ra.strict, strictB: rb.strict };
  if (!rb.strict) return { ok: false, why: 'B 侧含未建模关键字，无法确认这个实例真的被 B 拒绝', strictA: ra.strict, strictB: false };
  return { ok: true, why: null, strictA: true, strictB: true, rejectedBecause: rb.reasons };
}

// 从候选里挑最小且能复核通过的那一个。
export function bestWitness(a, b, candidates) {
  const verified = [];
  let sawUnverified = null;
  for (const instance of candidates) {
    const r = verifyWitness(a, b, instance);
    if (r.ok) verified.push({ instance, size: sizeOf(instance), rejectedBecause: r.rejectedBecause });
    else if (sawUnverified === null) sawUnverified = { instance, why: r.why };
  }
  if (verified.length === 0) return { witness: null, sawUnverified };
  verified.sort((x, y) => x.size - y.size || JSON.stringify(x.instance).localeCompare(JSON.stringify(y.instance)));
  return { witness: verified[0], sawUnverified };
}
