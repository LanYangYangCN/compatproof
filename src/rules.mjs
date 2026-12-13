// 规则表。每条规则都必须有一个**跑出来的**见证：
// `fixture:名字` 由 npm run sync 真跑一遍并断言该 code 出现在 findings 里；
// `mutation:名字` 是防御性分支，只有变异测试能触发，在表里显式写明。

export const SEVERITIES = ['error', 'warn', 'info', 'abstain'];

export const RULES = [
  {
    code: 'CP001',
    severity: 'error',
    title: '新版本收窄：存在旧版接受、新版拒绝的实例',
    detail: '反例已用严格验证器复核：在旧 schema 上接受、在新 schema 上拒绝。不是启发式警告，是一个能贴进 issue 的具体实例。',
    witness: 'fixture:enum-narrowed',
  },
  {
    code: 'CP002',
    severity: 'info',
    title: '包含关系已证明',
    detail: '逐条约束蕴含检查通过，且系统枚举没有找到反例。证明过程随结论一起打印，可以逐行核对。',
    witness: 'fixture:widening-safe',
  },
  {
    code: 'CP003',
    severity: 'error',
    title: '两个方向都不成立（不可比）',
    detail: '新版放宽了某些约束、又收紧了另一些。规则表式的差异工具只能报其中一半 —— 两个方向的用户都会坏。',
    witness: 'fixture:incomparable',
  },
  {
    code: 'CP004',
    severity: 'abstain',
    title: '该方向无法判定',
    detail: '超集一侧含未建模的关键字（patternProperties / if-then-else / unevaluated* 等）。缺依据时给「无法判定」，不给「安全」。',
    witness: 'fixture:unmodeled-superset',
  },
  {
    code: 'CP005',
    severity: 'abstain',
    title: '判否但造不出可复核的反例',
    detail: '推理器说这个方向不成立，但反例生成器造出的实例过不了严格复核（通常是接受侧含未建模关键字）。没有反例就不说破坏。',
    witness: 'fixture:unmodeled-subset',
  },
  {
    code: 'CP006',
    severity: 'warn',
    title: '推理器与枚举冲突',
    detail: '推理器说包含成立，系统枚举却找到了可复核反例。反例是硬证据，所以判破坏；但两个组件不一致说明推理器有 bug，这条要当缺陷查。',
    witness: 'mutation:prover-skips-maxlength',
  },
  {
    code: 'CP007',
    severity: 'error',
    title: '枚举取值被删掉',
    detail: '新版 enum / const 里少了旧版允许的取值。',
    witness: 'fixture:enum-narrowed',
  },
  {
    code: 'CP008',
    severity: 'error',
    title: '新增必填字段',
    detail: '新版把某个字段变成必填，旧客户端不会带它。',
    witness: 'fixture:required-added',
  },
  {
    code: 'CP009',
    severity: 'error',
    title: '未声明字段被收紧',
    detail: '新版用 additionalProperties 关掉了未声明字段，旧客户端多带的字段会被拒。',
    witness: 'fixture:additional-closed',
  },
  {
    code: 'CP010',
    severity: 'error',
    title: '类型被收窄',
    detail: '新版接受的 JSON 类型少了。',
    witness: 'fixture:type-narrowed',
  },
  {
    code: 'CP011',
    severity: 'error',
    title: '数值区间被收紧',
    detail: '新版的上下界更紧（含开闭区间变化）。',
    witness: 'fixture:range-tightened',
  },
  {
    code: 'CP012',
    severity: 'error',
    title: '长度区间被收紧',
    detail: '新版的字符串长度或数组元素数区间更紧。',
    witness: 'fixture:length-tightened',
  },
  {
    code: 'CP013',
    severity: 'error',
    title: '字段被移除且对象已关闭',
    detail: '新版不再声明某字段，同时 additionalProperties 为 false —— 该字段从「允许」变成「禁止」。',
    witness: 'fixture:property-removed-closed',
  },
  {
    code: 'CP014',
    severity: 'error',
    title: '可空性被移除',
    detail: '新版不再接受 null。',
    witness: 'fixture:nullable-removed',
  },
  {
    code: 'CP015',
    severity: 'info',
    title: '一侧是开放 schema',
    detail: '一侧是 true（接受一切）。包含判定退化为「另一侧是不是也接受一切」，结论仍然有效，但没有可展示的推理链 —— 通常说明 schema 还没写完。',
    witness: 'fixture:open-side',
  },
  {
    code: 'CP016',
    severity: 'warn',
    title: '某一侧接受不到任何实例',
    detail: '空真：不可满足的 schema 包含于任何 schema。这个结论在形式上成立、在工程上没有意义 —— 所以不报「兼容」，报这一条。',
    witness: 'fixture:unsatisfiable-side',
  },
  {
    code: 'CP017',
    severity: 'abstain',
    title: 'draft-04 的布尔型 exclusiveMinimum/Maximum',
    detail: 'draft-04 里 exclusiveMinimum 是布尔开关，2020-12 里是数字。语义不同，不猜，弃权。',
    witness: 'fixture:draft04-exclusive',
  },
  {
    code: 'CP018',
    severity: 'abstain',
    title: '递归 $ref',
    detail: '递归引用需要不动点求解，不在判定范围内。两个方向都弃权。',
    witness: 'fixture:recursive-ref',
  },
  {
    code: 'CP019',
    severity: 'error',
    title: '响应侧变宽',
    detail: '角色是 response 时，新响应必须是旧响应的子集：客户端只认得旧的那套。变宽意味着客户端可能收到没见过的形状。',
    witness: 'fixture:response-widened',
  },
  {
    code: 'CP020',
    severity: 'error',
    title: '新增了只能验证、不能推理的约束',
    detail: '新版加了 pattern / if-then-else 这类关键字：推理器没法证明包含，但枚举找到了具体反例 —— 照样是破坏。这条是「推理器弱、验证器强」的直接收益。',
    witness: 'fixture:pattern-added',
  },
  {
    code: 'CP021',
    severity: 'info',
    title: '另一侧不成立，但对本角色安全',
    detail: '方向是角色相关的：请求方向要 old ⊆ new，响应方向要 new ⊆ old。另一侧不成立说明这次改动在另一个角色上就是破坏 —— 同一个 schema 常被两边共用。',
    witness: 'fixture:widening-safe',
  },
];

const BY_CODE = new Map(RULES.map((r) => [r.code, r]));

export function rule(code) {
  const r = BY_CODE.get(code);
  if (!r) throw new Error(`未知规则 ${code}`);
  return r;
}

export function finding(code, detail, extra = {}) {
  const r = rule(code);
  return { code, severity: r.severity, title: r.title, detail: detail ?? r.detail, ...extra };
}
