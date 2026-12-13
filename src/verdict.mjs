// 判定：把「两个方向上的包含关系」翻译成「这次改动对谁有破坏」。
//
// 顺序不能换：
//   1. 可满足性 —— 一侧接受不到任何实例时包含关系空真，不能报兼容。
//   2. 两个方向的符号包含 —— 各自 yes / no / unknown。
//   3. 反例搜索 —— 只信**复核通过**的实例。
//
// 两条降级规则（方向相反，别混）：
//   · 推理器判否、却造不出可复核反例 → 退回弃权（没有反例就不说破坏）。
//   · 推理器判包含、枚举却找到可复核反例 → **判破坏**，同时报一条冲突警告。
//     反例是硬证据，推理器是可能写错的代码；冲突时不能让代码覆盖证据，
//     但必须把「我的推理器不同意」写在屏幕上。

import { normalize, isSatisfiable } from './schema.mjs';
import { contains, propsOf, effTypes } from './contain.mjs';
import { propose, sweep, bestWitness } from './witness.mjs';
import { finding } from './rules.mjs';

export const VERDICTS = {
  COMPATIBLE: 'compatible',
  BREAKING: 'breaking',
  UNKNOWN: 'unknown',
};

export const CLASSES = {
  EQUIVALENT: 'equivalent',
  WIDENING: 'widening',
  NARROWING: 'narrowing',
  INCOMPARABLE: 'incomparable',
  UNKNOWN: 'unknown',
};

export const EXIT = {
  compatible: 0,
  breaking: 1,
  unknown: 3,
};

const REASON_RULE = {
  enum: 'CP007',
  const: 'CP007',
  required: 'CP008',
  additional: 'CP009',
  type: 'CP010',
  range: 'CP011',
  multipleOf: 'CP011',
  length: 'CP012',
  'items-count': 'CP012',
  'items-element': 'CP012',
  pattern: 'CP020',
  unique: 'CP020',
  contains: 'CP020',
  dependent: 'CP020',
  propertyNames: 'CP020',
  oneOf: 'CP020',
  anyOf: 'CP020',
  not: 'CP020',
};

function search(X, Y, sweepMax) {
  const proposed = propose(X, Y);
  const sw = sweep(X, Y, { max: sweepMax });
  const { witness } = bestWitness(X, Y, [...proposed, ...sw.instances]);
  return { witness, proposed: proposed.length, sweep: sw };
}

// 把验证器给的失败路径（`/a/b` 或 `/0`）落到归一化节点上。
//
// 为什么必须走这一步：反例的失败点常常在**嵌套字段**上，
// 而 CP014「可空性被移除」要看的是「那个字段的旧类型里有没有 null」。
// 拿根节点去问，根节点没声明 type，答案永远是「不涉及可空性」，
// 于是嵌套字段的可空性移除会被错报成泛泛的「类型被收窄」—— 屏幕上的原因就不是真原因了。
function nodeAt(node, path) {
  let cur = node;
  for (const seg of String(path ?? '').split('/').filter(Boolean)) {
    if (!cur || cur.kind !== 'schema') return null;
    if (cur.properties && Object.prototype.hasOwnProperty.call(cur.properties, seg)) {
      cur = cur.properties[seg];
    } else if (cur.items) {
      cur = cur.items;
    } else if (cur.additionalProperties && typeof cur.additionalProperties === 'object') {
      cur = cur.additionalProperties;
    } else {
      return null;
    }
  }
  return cur;
}

function reasonRule(witness, acceptSide, rejectSide) {
  const first = witness?.rejectedBecause?.[0];
  if (!first) return 'CP001';
  // 归因要在**失败发生的那一层**做，不是在最外层。
  const aNode = nodeAt(acceptSide, first.path) ?? acceptSide;
  const bNode = nodeAt(rejectSide, first.path) ?? rejectSide;
  if (first.code === 'type') {
    // 「可空性被移除」和「类型被收窄」在验证器眼里都是 type 失败，
    // 但前者值得单独说：它是最常见的隐式破坏。
    //
    // 这里必须是 `aT !== null && aT.includes('null')`，不能写成「aT 为 null 就算允许 null」：
    // aT 为 null 的意思是「这一侧没声明类型」（true schema 或纯 const），
    // 那种情况下真正的原因是「旧版接受一切」，说成「可空性被移除」是在撒谎。
    const aT = effTypes(aNode);
    const bT = effTypes(bNode);
    const allowsNull = aT !== null && aT.includes('null');
    const rejectsNull = bT !== null && !bT.includes('null');
    if (allowsNull && rejectsNull) return 'CP014';
  }
  if (first.code === 'additional') {
    // 「字段被移除 + 对象已关闭」和「整体关掉未声明字段」是两件事。
    const aProps = propsOf(aNode);
    const bProps = propsOf(bNode);
    const removed = [...aProps.keys()].filter((k) => !bProps.has(k));
    if (removed.length > 0 && bNode.additionalProperties === false) return 'CP013';
  }
  return REASON_RULE[first.code] ?? 'CP001';
}

export function compare({ old, new: next, role = 'request', oldName = 'old', newName = 'new', sweepMax = 20000 } = {}) {
  if (role !== 'request' && role !== 'response') {
    throw new Error(`role 只能是 request 或 response，收到 ${JSON.stringify(role)}`);
  }
  if (old === undefined) throw new Error('缺少 old schema');
  if (next === undefined) throw new Error('缺少 new schema');

  const a = normalize(old, { name: oldName });
  const b = normalize(next, { name: newName });
  const A = a.node;
  const B = b.node;

  const satA = isSatisfiable(A);
  const satB = isSatisfiable(B);

  const fwdProver = contains(A, B);
  const bwdProver = contains(B, A);

  const fwd = search(A, B, sweepMax);
  const bwd = search(B, A, sweepMax);

  // 有复核通过的反例就是「不成立」，不管推理器怎么说。
  const fwdStatus = fwd.witness ? 'no' : fwdProver.status === 'yes' ? 'yes' : 'unknown';
  const bwdStatus = bwd.witness ? 'no' : bwdProver.status === 'yes' ? 'yes' : 'unknown';

  // witness 这里存的是**整个** {instance, size, rejectedBecause} 对象，不是裸实例。
  // 原因：裸实例可以是 null / 0 / "" / false，而 null 已经被用作「没有反例」的哨兵，
  // 两者混在一起就分不清「反例恰好是 null」和「找不到反例」—— 这会直接影响退出码的可信度。
  const dir = (label, prover, found) => ({
    label,
    prover: prover.status,
    status: found.witness ? 'no' : prover.status === 'yes' ? 'yes' : 'unknown',
    proof: prover.trace,
    why: prover.why,
    blocked: prover.blocked,
    witness: found.witness ?? null,
    rejectedBecause: found.witness ? found.witness.rejectedBecause : null,
    examined: found.sweep.total,
    truncated: found.sweep.truncated,
    conflict: prover.status === 'yes' && Boolean(found.witness),
  });

  const directions = {
    forward: dir(`${oldName} ⊆ ${newName}`, fwdProver, fwd),
    backward: dir(`${newName} ⊆ ${oldName}`, bwdProver, bwd),
  };

  // 「我根本没法建模」时，两个方向都必须显示成未判定。
  //
  // 这两条路径是在 directions 算完之后才提前 return 的，如果不覆盖，
  // 屏幕上会出现「结论 unknown / 分类 unknown」配「v1 ⊆ v2 yes 已证明」——
  // 自相矛盾，而且那个「已证明」是拿残缺的模型算出来的，比不给结论更糟。
  const undecided = (why) => {
    const one = (d) => ({ ...d, prover: 'unknown', status: 'unknown', proof: [], why, undecided: true, witness: null, rejectedBecause: null, conflict: false });
    return { forward: one(directions.forward), backward: one(directions.backward) };
  };

  const findings = [];
  const notes = [...A.notes, ...B.notes];
  for (const n of [...a.ignored, ...b.ignored]) {
    notes.push(`${n.where}: 关键字 ${n.keyword} 不参与包含推理`);
  }

  // 0. 连建模都没有的东西：递归 $ref、draft-04 布尔型区间开关。
  //    这两个不是「某一侧更严」，是「我看不懂」—— 两个方向一起弃权。
  if (a.recursive.length > 0 || b.recursive.length > 0) {
    const refs = [...a.recursive, ...b.recursive].map((r) => r.ref).join('、');
    findings.push(finding('CP018', `检测到递归 $ref（${refs}），需要不动点求解，两个方向都弃权。`));
    return {
      role, oldName, newName, verdict: VERDICTS.UNKNOWN, exitCode: EXIT.unknown,
      classification: CLASSES.UNKNOWN, directions: undecided('检测到递归 $ref，不在判定范围内'),
      witness: null, findings, notes,
      satisfiable: { old: satA.ok, new: satB.ok },
    };
  }
  const draft04 = [...a.blocking, ...b.blocking].filter((x) => x.keyword.includes('布尔形态'));
  if (draft04.length > 0) {
    findings.push(finding('CP017', `${draft04.map((x) => x.where).join('、')} 用了 draft-04 的布尔形态，语义与 2020-12 不同，两个方向都弃权。`));
    return {
      role, oldName, newName, verdict: VERDICTS.UNKNOWN, exitCode: EXIT.unknown,
      classification: CLASSES.UNKNOWN, directions: undecided('draft-04 的布尔型区间开关，语义不同'),
      witness: null, findings, notes,
      satisfiable: { old: satA.ok, new: satB.ok },
    };
  }

  // 1. 可满足性优先：空真不是兼容。
  if (!satA.ok) {
    findings.push(finding('CP016', `${oldName} 接受不到任何实例：${satA.reason}。此时任何包含关系都空真。`));
    return {
      role, oldName, newName, verdict: VERDICTS.UNKNOWN, exitCode: EXIT.unknown,
      classification: CLASSES.UNKNOWN, directions, witness: null, findings, notes,
      satisfiable: { old: false, new: satB.ok },
    };
  }
  if (!satB.ok) {
    findings.push(finding('CP016', `${newName} 接受不到任何实例：${satB.reason}。新版本会拒绝所有请求。`));
  }

  // 2. 分类
  let classification;
  if (fwdStatus === 'unknown' || bwdStatus === 'unknown') classification = CLASSES.UNKNOWN;
  else if (fwdStatus === 'yes' && bwdStatus === 'yes') classification = CLASSES.EQUIVALENT;
  else if (fwdStatus === 'yes') classification = CLASSES.WIDENING;
  else if (bwdStatus === 'yes') classification = CLASSES.NARROWING;
  else classification = CLASSES.INCOMPARABLE;

  // 3. 角色决定哪个方向必须成立：请求方向要 old ⊆ new，响应方向要 new ⊆ old。
  const relevantKey = role === 'request' ? 'forward' : 'backward';
  const otherKey = role === 'request' ? 'backward' : 'forward';
  const relevant = directions[relevantKey];
  const other = directions[otherKey];
  const relevantFound = relevantKey === 'forward' ? fwd : bwd;
  const acceptSide = role === 'request' ? A : B;
  const rejectSide = role === 'request' ? B : A;

  let verdict;
  let witness = null;

  if (relevant.status === 'no') {
    verdict = VERDICTS.BREAKING;
    witness = relevant.witness;
    findings.push(finding('CP001', role === 'request'
      ? `${relevant.label} 不成立：存在旧版接受、新版拒绝的实例。`
      : `${relevant.label} 不成立：存在新版会产生、旧版不认的实例。`));
    const reason = role === 'response' && other.status === 'yes'
      ? 'CP019'
      : reasonRule(relevantFound.witness, acceptSide, rejectSide);
    findings.push(finding(reason));
    if (classification === CLASSES.INCOMPARABLE) {
      findings.push(finding('CP003', '两个方向都不成立：新版既放宽了某些约束、又收紧了另一些。'));
    }
    if (relevant.conflict) {
      findings.push(finding('CP006', `${relevant.label} 的推理器说包含成立，但系统枚举找到了可复核反例 ${JSON.stringify(relevant.witness.instance)}。反例是硬证据，所以判破坏；但我的推理器与它不一致，这条要当 bug 查。`));
    }
  } else if (relevant.status === 'unknown') {
    verdict = VERDICTS.UNKNOWN;
    if (relevant.blocked.length > 0) {
      findings.push(finding('CP004', `${relevant.label} 无法判定：${relevant.why ?? '超集一侧含未建模关键字'}`, { blocked: relevant.blocked }));
    } else {
      findings.push(finding('CP005', `${relevant.label} 无法判定：推理器判否（${relevant.why ?? '未给原因'}），但反例生成器造出的实例过不了严格复核，所以不说破坏。`));
    }
  } else {
    verdict = VERDICTS.COMPATIBLE;
    findings.push(finding('CP002', `${relevant.label} 已证明：${relevant.proof.length} 条约束蕴含成立，系统枚举 ${relevant.examined} 个实例未找到反例。`));
    if (other.status === 'no') {
      findings.push(finding('CP021', `${other.label} 不成立（${classification === CLASSES.WIDENING ? '新版放宽了' : '新版收窄了'}）：对 ${role} 角色是安全的，换个角色看就是破坏。`));
    }
    if (other.status === 'unknown') {
      findings.push(finding('CP004', `另一侧 ${other.label} 无法判定：${other.why ?? '超集一侧含未建模关键字'}`, { blocked: other.blocked }));
    }
  }

  // 一侧是开放 schema：包含关系只有「全部」或「没有」两种可能，没有信息量。
  if (A.kind === 'true' || B.kind === 'true') {
    findings.push(finding('CP015', '一侧是 true（接受一切），包含关系没有信息量。'));
  }

  if (fwd.sweep.truncated || bwd.sweep.truncated) {
    notes.push(`反例搜索被截断：forward 生成 ${fwd.sweep.total} 个候选、backward ${bwd.sweep.total} 个，只检查了前 ${sweepMax} 个。截断只削弱对推理器的自检，不影响包含证明本身。`);
  }

  return {
    role, oldName, newName, verdict, exitCode: EXIT[verdict],
    classification, directions, witness, findings, notes,
    satisfiable: { old: satA.ok, new: satB.ok },
  };
}
