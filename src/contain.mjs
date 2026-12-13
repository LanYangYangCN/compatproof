// 符号包含判定：`A ⊆ B` 吗？
//
// 判定是**按 B 的约束逐条问「A 蕴含它吗」**。这个方向很关键：
// A 身上那些我不认识的关键字只会让 A 变小，永远不会让 `A ⊆ B` 变假，
// 所以可以安静忽略；B 身上不认识的关键字才会让判定失去依据 —— 那才弃权。
//
// 返回值只有三种：yes / no / unknown。unknown 不是「大概不行」，
// 是「我没有依据」；调用方不许把它折进 no，也不许折进 yes。

import { appliesTo, isSatisfiable, blankNode } from './schema.mjs';

export function conjunction(nodes) {
  const list = nodes.filter(Boolean);
  if (list.length === 0) return { ...blankNode('<空合取>'), kind: 'true' };
  if (list.length === 1) return list[0];
  const node = blankNode();
  node.allOf = list;
  return node;
}

// 两个类型集合有没有公共实例。integer 与 number 互相有交，别漏。
function typesOverlap(p, q) {
  return p.some((x) => q.includes(x) || (x === 'integer' && q.includes('number')) || (x === 'number' && q.includes('integer')));
}

function intersectTypes(a, b) {  const out = [];
  for (const x of a) {
    if (b.includes(x)) {
      out.push(x);
      continue;
    }
    if (x === 'integer' && b.includes('number')) out.push('integer');
    else if (x === 'number' && b.includes('integer')) out.push('integer');
  }
  return [...new Set(out)];
}

export function effTypes(node) {
  if (!node || node.kind !== 'schema') return null;
  let acc = node.types;
  for (const sub of node.allOf) {
    const t = effTypes(sub);
    if (t === null) continue;
    acc = acc === null ? t : intersectTypes(acc, t);
  }
  return acc;
}

export function typeSubset(a, b) {
  if (b === null) return true;
  if (a === null) return false;
  return a.every((t) => b.includes(t) || (t === 'integer' && b.includes('number')));
}

function effRange(node, loKey, hiKey, acc = { lo: -Infinity, loEx: false, hi: Infinity, hiEx: false }) {
  if (!node || node.kind !== 'schema') return acc;
  const loV = node[loKey];
  const hiV = node[hiKey];
  const loEx = node.exclusiveMinimum === true && loKey === 'minimum';
  const hiEx = node.exclusiveMaximum === true && hiKey === 'maximum';
  if (loV !== undefined) {
    if (loV > acc.lo) {
      acc.lo = loV;
      acc.loEx = loEx;
    } else if (loV === acc.lo) {
      acc.loEx = acc.loEx || loEx;
    }
  }
  if (hiV !== undefined) {
    if (hiV < acc.hi) {
      acc.hi = hiV;
      acc.hiEx = hiEx;
    } else if (hiV === acc.hi) {
      acc.hiEx = acc.hiEx || hiEx;
    }
  }
  for (const sub of node.allOf) effRange(sub, loKey, hiKey, acc);
  return acc;
}

function loImplies(a, b) {
  if (b.lo === -Infinity) return true;
  if (a.lo === -Infinity) return false;
  if (a.lo > b.lo) return true;
  if (a.lo < b.lo) return false;
  return a.loEx || !b.loEx;
}

function hiImplies(a, b) {
  if (b.hi === Infinity) return true;
  if (a.hi === Infinity) return false;
  if (a.hi < b.hi) return true;
  if (a.hi > b.hi) return false;
  return a.hiEx || !b.hiEx;
}

export function requiredOf(node, acc = new Set()) {
  if (!node || node.kind !== 'schema') return acc;
  for (const r of node.required) acc.add(r);
  if (node.hasConst && node.constValue && typeof node.constValue === 'object' && !Array.isArray(node.constValue)) {
    for (const k of Object.keys(node.constValue)) acc.add(k);
  }
  for (const sub of node.allOf) requiredOf(sub, acc);
  return acc;
}

export function propsOf(node, acc = new Map()) {
  if (!node || node.kind !== 'schema') return acc;
  for (const [name, sub] of Object.entries(node.properties)) {
    acc.set(name, acc.has(name) ? conjunction([acc.get(name), sub]) : sub);
  }
  for (const sub of node.allOf) propsOf(sub, acc);
  return acc;
}

function additionalOf(node) {
  // allOf 里最严的那个说了算：false 比 schema 严，schema 比 true 严。
  let acc = node.additionalProperties;
  for (const sub of node.allOf) {
    const s = additionalOf(sub);
    if (s === false) return false;
    if (s !== true) acc = acc === true ? s : conjunction([acc, s]);
  }
  return acc;
}

function itemsOf(node) {
  let acc = node.items;
  for (const sub of node.allOf) {
    const s = itemsOf(sub);
    if (s) acc = acc ? conjunction([acc, s]) : s;
  }
  return acc;
}

function isUnsatisfiable(node) {
  return !isSatisfiable(node).ok;
}

function yes(trace, extra = {}) {
  return { status: 'yes', why: null, blocked: [], trace, ...extra };
}

function no(why, trace = []) {
  return { status: 'no', why, blocked: [], trace };
}

function unknown(why, blocked = [], trace = []) {
  return { status: 'unknown', why, blocked, trace };
}

// 主判定：A ⊆ B 吗。
export function implies(a, b, path = '') {
  const label = path || '/';

  if (b.kind === 'true') return yes([`${label}: B 是 true，接受一切`]);
  if (b.kind === 'false') {
    if (isUnsatisfiable(a)) return yes([`${label}: A 不可满足，空真`], { vacuous: true });
    return no('B 是 false，拒绝一切', [`${label}: B 是 false`]);
  }
  if (a.kind === 'false') return yes([`${label}: A 是 false，空真`], { vacuous: true });
  if (a.kind === 'true') {
    if (b.kind === 'true') return yes([`${label}: 两边都是 true`]);
    return no('A 是 true，接受一切，而 B 有约束', [`${label}: A 是 true`]);
  }
  if (a.kind === 'recursive' || b.kind === 'recursive') {
    return unknown('递归 $ref 不展开，无法判定', [{ keyword: '$ref(递归)', where: label }]);
  }

  // B 自己身上有未建模的关键字：这个方向的判定没有依据。
  if (b.blocking.length > 0) {
    return unknown(
      `B 侧含未建模关键字 ${b.blocking.map((x) => x.keyword).join('、')}`,
      b.blocking.map((x) => ({ ...x, side: 'B' })),
      [`${label}: B 侧未建模 ${b.blocking.map((x) => x.keyword).join('、')}`],
    );
  }

  if (isUnsatisfiable(a)) {
    return yes([`${label}: A 不可满足，包含关系空真`], { vacuous: true });
  }

  // A 是析取：每个分支都包含于 B，才成立。
  const branches = a.anyOf.length > 0 ? a.anyOf : a.oneOf;
  if (branches.length > 0) {
    const traces = [];
    for (let i = 0; i < branches.length; i += 1) {
      const sub = implies(branches[i], b, `${label}|分支${i + 1}`);
      if (sub.status !== 'yes') {
        return sub.status === 'no'
          ? no(`A 的第 ${i + 1} 个析取分支不包含于 B：${sub.why}`, [...traces, ...sub.trace])
          : unknown(`A 的第 ${i + 1} 个析取分支无法判定：${sub.why}`, sub.blocked, [...traces, ...sub.trace]);
      }
      traces.push(...sub.trace);
    }
    traces.push(`${label}: A 的 ${branches.length} 个析取分支都包含于 B`);
    return yes(traces);
  }

  if (a.not) {
    return unknown('A 是 not 表达式（否定），不在判定范围内', [{ keyword: 'not', where: label, side: 'A' }]);
  }

  const trace = [];
  const aTypes = effTypes(a);
  const bTypes = effTypes(b);

  // type
  if (!typeSubset(aTypes, bTypes)) {
    return no(
      `A 的类型 ${aTypes === null ? '任意' : aTypes.join('|')} 不包含于 B 的 ${bTypes === null ? '任意' : bTypes.join('|')}`,
      [`${label}: type 不成立`],
    );
  }
  trace.push(`${label}: type ${aTypes === null ? '任意' : aTypes.join('|')} ⊆ ${bTypes === null ? '任意' : bTypes.join('|')}`);

  // const / enum
  if (b.hasConst || b.enumValues !== null) {
    const allowed = b.hasConst ? [b.constValue] : b.enumValues;
    if (a.hasConst) {
      if (!allowed.some((v) => same(v, a.constValue))) {
        return no(`A 的 const ${JSON.stringify(a.constValue)} 不在 B 的取值集合里`, trace);
      }
      trace.push(`${label}: const ${JSON.stringify(a.constValue)} 在 B 的取值集合里`);
    } else if (a.enumValues !== null) {
      const outside = a.enumValues.filter((v) => !allowed.some((w) => same(v, w)));
      if (outside.length > 0) {
        return no(`A 的 enum 里有 ${JSON.stringify(outside[0])} 不在 B 的取值集合里`, trace);
      }
      trace.push(`${label}: enum ${a.enumValues.length} 个取值全在 B 的取值集合里`);
    } else {
      return no('A 没有枚举约束（取值无限），B 的取值集合有限', trace);
    }
  }

  // 数值区间
  if (appliesTo('minimum', aTypes) || appliesTo('maximum', aTypes)) {
    const aR = effRange(a, 'minimum', 'maximum');
    const bR = effRange(b, 'minimum', 'maximum');
    if (!loImplies(aR, bR) || !hiImplies(aR, bR)) {
      return no(`A 的数值区间 [${aR.lo}${aR.loEx ? ')' : ']'} .. ${aR.hiEx ? '(' : '['}${aR.hi}] 不在 B 的 [${bR.lo}${bR.loEx ? ')' : ']'} .. ${bR.hiEx ? '(' : '['}${bR.hi}] 内`, trace);
    }
    if (bR.lo !== -Infinity || bR.hi !== Infinity) trace.push(`${label}: 数值区间 ⊆`);
  }

  // 字符串长度
  if (appliesTo('minLength', aTypes) || appliesTo('maxLength', aTypes)) {
    const aR = effRange(a, 'minLength', 'maxLength');
    const bR = effRange(b, 'minLength', 'maxLength');
    if (!loImplies(aR, bR) || !hiImplies(aR, bR)) {
      return no(`A 的字符串长度区间不包含于 B 的（${aR.lo}..${aR.hi} vs ${bR.lo}..${bR.hi}）`, trace);
    }
    if (bR.lo !== -Infinity || bR.hi !== Infinity) trace.push(`${label}: 字符串长度区间 ⊆`);
  }

  // 数组长度
  if (appliesTo('minItems', aTypes) || appliesTo('maxItems', aTypes)) {
    const aR = effRange(a, 'minItems', 'maxItems');
    const bR = effRange(b, 'minItems', 'maxItems');
    if (!loImplies(aR, bR) || !hiImplies(aR, bR)) {
      return no(`A 的数组长度区间不包含于 B 的（${aR.lo}..${aR.hi} vs ${bR.lo}..${bR.hi}）`, trace);
    }
    if (bR.lo !== -Infinity || bR.hi !== Infinity) trace.push(`${label}: 数组长度区间 ⊆`);
  }

  // items
  if (b.items) {
    if (!appliesTo('items', aTypes)) {
      trace.push(`${label}: A 不会是数组，items 空真`);
    } else {
      const aItems = itemsOf(a);
      if (!aItems) return no('A 没有声明 items（任意元素），B 声明了元素约束', trace);
      const sub = implies(aItems, b.items, `${label}/items`);
      if (sub.status !== 'yes') return sub.status === 'no' ? no(`元素约束不成立：${sub.why}`, [...trace, ...sub.trace]) : unknown(`元素约束无法判定：${sub.why}`, sub.blocked, [...trace, ...sub.trace]);
      trace.push(...sub.trace);
    }
  }

  // required
  if (b.required.length > 0 && appliesTo('required', aTypes)) {
    const aReq = requiredOf(a);
    const missing = b.required.filter((r) => !aReq.has(r));
    if (missing.length > 0) {
      return no(`B 要求字段 ${missing.join(',')}，A 不要求它一定出现`, trace);
    }
    trace.push(`${label}: required {${[...aReq].join(',')}} ⊇ {${b.required.join(',')}}`);
  }

  // properties
  const bProps = propsOf(b);
  const aProps = propsOf(a);
  const aAdd = additionalOf(a);
  if (bProps.size > 0 && appliesTo('properties', aTypes)) {
    for (const [name, bSub] of bProps) {
      const aSub = aProps.get(name);
      if (aSub === undefined && aAdd === false) {
        trace.push(`${label}/${name}: A 禁止该字段，B 的约束空真`);
        continue;
      }
      const aEffective = conjunction([aSub, typeof aAdd === 'object' ? aAdd : null]);
      if (aEffective.kind === 'true') {
        return no(`B 对字段 ${name} 有约束，A 对该字段没有约束`, trace);
      }
      const sub = implies(aEffective, bSub, `${label}/${name}`);
      if (sub.status !== 'yes') {
        return sub.status === 'no'
          ? no(`字段 ${name} 的约束不成立：${sub.why}`, [...trace, ...sub.trace])
          : unknown(`字段 ${name} 的约束无法判定：${sub.why}`, sub.blocked, [...trace, ...sub.trace]);
      }
      trace.push(...sub.trace);
    }
  }

  // additionalProperties
  const bAdd = additionalOf(b);
  if (bAdd !== true && appliesTo('additionalProperties', aTypes)) {
    if (bAdd === false) {
      if (aAdd !== false) {
        return no('B 禁止未声明字段，A 允许（或未禁止）未声明字段', trace);
      }
      const extra = [...aProps.keys()].filter((k) => !bProps.has(k));
      if (extra.length > 0) {
        return no(`A 声明了字段 ${extra.join(',')}，B 既不声明也不允许（additionalProperties: false）`, trace);
      }
      trace.push(`${label}: 未声明字段两边都禁止`);
    } else {
      for (const [name, aSub] of aProps) {
        if (bProps.has(name)) continue;
        const sub = implies(aSub, bAdd, `${label}/${name}`);
        if (sub.status !== 'yes') {
          return sub.status === 'no'
            ? no(`字段 ${name} 在 B 里属于未声明字段，约束不成立：${sub.why}`, [...trace, ...sub.trace])
            : unknown(`字段 ${name} 在 B 里属于未声明字段，无法判定：${sub.why}`, sub.blocked, [...trace, ...sub.trace]);
        }
        trace.push(...sub.trace);
      }
      if (typeof aAdd === 'object') {
        const sub = implies(aAdd, bAdd, `${label}/*`);
        if (sub.status !== 'yes') return sub.status === 'no' ? no(`未声明字段的约束不成立：${sub.why}`, [...trace, ...sub.trace]) : unknown(`未声明字段的约束无法判定：${sub.why}`, sub.blocked, [...trace, ...sub.trace]);
      } else if (aAdd === true) {
        return no('A 允许任意未声明字段，B 对未声明字段有约束', trace);
      }
      trace.push(`${label}: 未声明字段的约束 ⊆`);
    }
  }

  // B 的 allOf：每条都要蕴含
  for (let i = 0; i < b.allOf.length; i += 1) {
    const sub = implies(a, b.allOf[i], `${label}&${i + 1}`);
    if (sub.status !== 'yes') {
      return sub.status === 'no' ? no(`B 的 allOf 第 ${i + 1} 条不成立：${sub.why}`, [...trace, ...sub.trace]) : unknown(`B 的 allOf 第 ${i + 1} 条无法判定：${sub.why}`, sub.blocked, [...trace, ...sub.trace]);
    }
    trace.push(...sub.trace);
  }

  // B 的 anyOf：至少一条被蕴含即可（充分条件）。
  // 一条都不成立时**不能判否** —— A 的实例可能分散在不同分支里，
  // 「没有单条分支被蕴含」不等于「A 不包含于 anyOf」。
  if (b.anyOf.length > 0) {
    let proved = -1;
    let firstUnknown = null;
    for (let i = 0; i < b.anyOf.length; i += 1) {
      const sub = implies(a, b.anyOf[i], `${label}|anyOf${i + 1}`);
      if (sub.status === 'yes') {
        proved = i;
        trace.push(...sub.trace);
        break;
      }
      if (sub.status === 'unknown' && firstUnknown === null) firstUnknown = sub;
    }
    if (proved < 0) {
      return unknown(
        firstUnknown
          ? `B 的 anyOf 没有一条能被证明蕴含：${firstUnknown.why}`
          : 'B 的 anyOf 没有一条分支被 A 蕴含，但 A 的实例可能分散在多个分支里',
        [{ keyword: 'anyOf', where: label, side: 'B' }],
        trace,
      );
    }
    trace.push(`${label}: anyOf 第 ${proved + 1} 条被蕴含`);
  }

  // B 的 oneOf：恰好一条分支成立。
  if (b.oneOf.length > 0) {
    const results = b.oneOf.map((sub, i) => implies(a, sub, `${label}|oneOf${i + 1}`));
    const provedIdx = results.map((r, i) => (r.status === 'yes' ? i : -1)).filter((i) => i >= 0);

    // 两条以上分支同时被 A 蕴含 → A 的每个实例都同时命中多条 → oneOf 必然拒绝。
    // 这是**唯一**能从 oneOf 上判否的可靠情形，别放过它。
    if (provedIdx.length >= 2) {
      return no(`B 的 oneOf 有 ${provedIdx.length} 条分支同时被 A 蕴含：A 的实例会同时命中多条，oneOf 必然拒绝`, trace);
    }
    if (provedIdx.length === 0) {
      return unknown(
        `B 的 oneOf 没有一条分支被 A 蕴含（A 的实例可能分散在多个分支里）`,
        [{ keyword: 'oneOf', where: label, side: 'B' }],
        trace,
      );
    }

    // 恰好一条被蕴含。还要证明 A 的实例**不会**命中其余任何一条。
    //
    // 这里曾经写成「其余分支不能被 A 蕴含（implies 为 no）」—— 那是不成立的：
    // implies(a, branch) === no 只说明「存在某个 A 实例不满足它」，
    // 完全不能排除「另一些 A 实例满足它」。
    // 反例：A = number，B = oneOf[number, integer]。旧判据会判 yes，
    // 而整数同时命中两条分支，oneOf 必然拒绝整数 —— 假绿灯，正好在最危险的方向上。
    // 现在只认一个便宜的充分条件：其余分支与 A 的**类型集合完全不相交**。
    const aT = effTypes(a);
    const others = b.oneOf.filter((_, i) => i !== provedIdx[0]);
    const disjoint = aT !== null && others.every((sub) => {
      const t = effTypes(sub);
      return t !== null && !typesOverlap(t, aT);
    });
    if (!disjoint) {
      return unknown(
        `B 的 oneOf 其余分支与 A 的类型有交，无法确定 A 的实例只命中一条`,
        [{ keyword: 'oneOf', where: label, side: 'B' }],
        trace,
      );
    }
    trace.push(...results[provedIdx[0]].trace);
    trace.push(`${label}: oneOf 恰好第 ${provedIdx[0] + 1} 条成立（其余分支类型不相交）`);
  }

  // B 的 not：只有「A 包含于 not 的内层」才能判否。
  if (b.not) {
    const inner = implies(a, b.not, `${label}¬`);
    if (inner.status === 'yes') return no('A 的实例全部落在 B 的 not 里', trace);
    return unknown('B 的 not 表达式无法判定', [{ keyword: 'not', where: label, side: 'B' }], trace);
  }

  return yes(trace);
}

function same(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

export function contains(a, b) {
  return implies(a, b, '');
}
