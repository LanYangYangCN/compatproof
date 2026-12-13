// 规则表 ↔ 实现 ↔ 夹具 的三方对账。
//
// 这里做 10 项检查，任何一项不过就退出码 1。它挡的是三类最常见的假绿灯：
// ① 规则表里写了、代码里没人报（僵尸规则）；
// ② 夹具跑了但那条 code 没出现（见证是编的）；
// ③ 磁盘上有夹具、表里没引用（孤儿），或者反过来（缺失）。
//
// 注意：这个脚本不看退出码，只看对账结果 —— 因为「跑完了」和「跑对了」是两件事。

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as api from '../src/index.mjs';
import { RULES, SEVERITIES } from '../src/rules.mjs';
import { runAllWitnesses, witnessTable, mutationWitnesses, audit, fixtureNames, fixtureWitnesses } from '../examples/witnesses.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const checks = [];
function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail });
  } catch (e) {
    checks.push({ name, ok: false, detail: e.message });
  }
}
function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

const srcText = readdirSync(SRC)
  .filter((f) => f.endsWith('.mjs') && f !== 'rules.mjs')
  .map((f) => readFileSync(join(SRC, f), 'utf8'))
  .join('\n');

check('01 规则编号连续且不重复', () => {
  const codes = RULES.map((r) => r.code);
  must(new Set(codes).size === codes.length, '有重复编号');
  codes.forEach((c, i) => must(c === `CP${String(i + 1).padStart(3, '0')}`, `${c} 的序号不对`));
  return `${codes.length} 条，CP001..${codes[codes.length - 1]}`;
});

check('02 每条规则的 severity / title / detail / witness 都齐全', () => {
  for (const r of RULES) {
    must(SEVERITIES.includes(r.severity), `${r.code} 的 severity ${r.severity} 不在枚举里`);
    must(typeof r.title === 'string' && r.title.length > 0, `${r.code} 缺 title`);
    must(typeof r.detail === 'string' && r.detail.length > 0, `${r.code} 缺 detail`);
    must(/^(fixture|mutation):/.test(String(r.witness)), `${r.code} 的 witness 格式不对`);
  }
  return `${RULES.length} 条全部齐全`;
});

check('03 每条规则在 src/ 都有发射点（无僵尸规则）', () => {
  const missing = RULES.filter((r) => !srcText.includes(r.code)).map((r) => r.code);
  must(missing.length === 0, `无发射点：${missing.join(' ')}`);
  return `${RULES.length} 条都有发射点`;
});

check('04 每条 fixture 见证真的触发', () => {
  const rows = runAllWitnesses();
  const dead = rows.filter((r) => !r.emitted);
  must(dead.length === 0, `跑了但没触发：${dead.map((r) => `${r.code}@${r.fixture}`).join(' ')}`);
  return `${rows.length} 条见证全部触发`;
});

check('05 没有孤儿夹具（磁盘上有、表里没引用）', () => {
  const a = audit();
  must(a.orphanFixtures.length === 0, `孤儿：${a.orphanFixtures.join(' ')}`);
  return `${fixtureNames().length} 个夹具全部被引用`;
});

check('06 没有缺失夹具（表里引用了、磁盘上没有）', () => {
  const a = audit();
  must(a.missingFixtures.length === 0, `缺失：${a.missingFixtures.join(' ')}`);
  return `${fixtureWitnesses().size} 个引用全部存在`;
});

check('07 没有漏登记 witness 的规则', () => {
  const a = audit();
  must(a.noWitness.length === 0, `漏登记：${a.noWitness.join(' ')}`);
  must(a.badKind.length === 0, `前缀不合法：${a.badKind.join(' ')}`);
  return '全部规则都登记了见证类型';
});

check('08 mutation 见证只在变异测试里触发，且在 src/ 有发射点', () => {
  const m = mutationWitnesses();
  must(m.length > 0, '一条 mutation 见证都没有');
  for (const x of m) must(srcText.includes(x.code), `${x.code} 在 src/ 里没有发射点`);
  const names = m.map((x) => x.name);
  const mutSrc = readFileSync(join(ROOT, 'scripts', 'mutate.mjs'), 'utf8');
  for (const n of names) must(mutSrc.includes(n), `变异脚本里没有 ${n} 这个变异`);
  return `${m.map((x) => `${x.code}(${x.name})`).join('、')}`;
});

check('09 公共 API 面齐全（名单与模块导出双向对齐）', () => {
  // 这份名单是「契约声明」，模块是实现。只做 wanted ⊆ api 是单向的：
  // 模块后来多导出了名字，名单不动，脚本照样全绿，而屏幕上那个数字会停在旧值
  // —— 铁律 20「数出来要问权威来源」和铁律 90「对账脚本口径错会伪装成被检查的东西错」。
  // 所以必须双向：缺的报缺失，多的报「名单过期」。
  const wanted = [
    'VERSION', 'ANNOTATIONS', 'TYPES', 'CLASSES', 'VERDICTS', 'DECIDED', 'VALIDATE_ONLY',
    'EXIT', 'SEVERITIES',
    'normalize', 'blankNode', 'isSatisfiable', 'collect', 'appliesTo', 'jsonTypeOf', 'deepEqual', 'SchemaError',
    'validate', 'accepts', 'strictlyAccepts',
    'contains', 'implies', 'conjunction', 'effTypes', 'typeSubset', 'propsOf', 'requiredOf',
    'propose', 'sweep', 'poolFor', 'sampleFor', 'violateFor', 'verifyWitness', 'bestWitness',
    'compare', 'RULES', 'rule', 'finding',
    'renderText', 'renderJson',
    'run', 'main', 'loadPair', 'pairFromDocument', 'UsageError',
  ];
  const missing = wanted.filter((k) => api[k] === undefined);
  must(missing.length === 0, `导出缺失：${missing.join(' ')}`);
  const actual = Object.keys(api);
  const unlisted = actual.filter((k) => !wanted.includes(k));
  must(unlisted.length === 0, `模块导出了名单里没有的名字（名单过期）：${unlisted.join(' ')}`);
  must(actual.length === wanted.length, `名单 ${wanted.length} 个，模块实际 ${actual.length} 个`);
  return `${wanted.length} 个名字双向对齐（模块实际导出 ${actual.length} 个）`;
});

check('10 规则表与 CLI rules 输出条数一致', () => {
  const r = api.run(['rules']);
  must(r.code === 0, `rules 子命令退出码 ${r.code}`);
  must(r.out.includes(`${RULES.length} 条规则`), 'rules 输出的条数与规则表不一致');
  const lines = r.out.split('\n').filter((l) => /^\s+CP\d{3}/.test(l));
  must(lines.length === RULES.length, `rules 只打印了 ${lines.length} 条，表里有 ${RULES.length} 条`);
  return `两边都是 ${RULES.length} 条`;
});

const width = Math.max(...checks.map((c) => c.name.length));
for (const c of checks) {
  process.stdout.write(`${c.ok ? 'OK  ' : 'FAIL'} ${c.name.padEnd(width)}  ${c.detail}\n`);
}
const failed = checks.filter((c) => !c.ok);
process.stdout.write(`\n${checks.length - failed.length}/${checks.length} 项对账通过\n`);
process.exitCode = failed.length === 0 ? 0 : 1;
