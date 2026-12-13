// 变异测试：把实现改坏一点点，看测试会不会红，并且**红在预期的那一条**。
//
// 两个前提缺一不可：
// ① 跑变异之前先确认基线全绿 —— 否则预存失败会让每个变异都被算「抓住」；
// ② 断言失败信息里出现预期的用例名 —— 否则分不清「抓住了我造的变异」
//    和「因为别的原因红了」。
//
// 用法：
//   node scripts/mutate.mjs            跑全部
//   node scripts/mutate.mjs --list     只列名字

import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cleanEnv } from './lib/clean-env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// 互斥锁。这个脚本会**改写源码**，两个实例同时跑会互相覆盖：
// 一个实例把 A 文件改坏、另一个实例读到的「原始内容」已经是坏的那份，
// 最后 restore 回去的还是坏的那份。实测踩过一次（并发递归里跑了十几个实例，
// 一个 `if (false)` 留在了 schema.mjs 里，而所有测试照样「绿」——
// 因为那一次改的是还没被用例覆盖的分支，直到下一轮才发现）。
const LOCK = join(ROOT, 'scripts', '.mutate.lock');
if (existsSync(LOCK)) {
  process.stderr.write(`变异测试已经在跑（锁文件 ${LOCK}）。它改的是源码，不能并发。\n`);
  process.exit(1);
}
writeFileSync(LOCK, `${process.pid}\n`);

// 每个变异：改哪个文件、改哪段、跑哪份测试、必须红在哪条用例上。
const MUTATIONS = [
  {
    name: 'prover-skips-maxlength',
    why: '推理器跳过字符串长度区间 → 应该由枚举抓到反例并报 CP006 冲突',
    file: 'src/contain.mjs',
    from: "  if (appliesTo('minLength', aTypes) || appliesTo('maxLength', aTypes)) {",
    to: "  if (false) {",
    test: 'test/verdict.test.mjs',
    expect: /length-tightened/,
  },
  {
    name: 'eval-ignores-enum',
    why: '验证器不查 enum → 枚举收窄就抓不住了',
    file: 'src/eval.mjs',
    from: '  if (node.enumValues !== null && !node.enumValues.some((v) => deepEqual(v, instance))) {',
    to: '  if (false) {',
    test: 'test/verdict.test.mjs',
    expect: /enum-narrowed/,
  },
  {
    name: 'witness-skips-strict-gate',
    why: '反例不要求 A 侧严格接受 → 未建模的 A 也能「坐实」破坏（假的破坏）',
    file: 'src/witness.mjs',
    from: '  if (!ra.strict) return { ok: false, why:',
    to: '  if (false) return { ok: false, why:',
    test: 'test/verdict.test.mjs',
    expect: /unmodeled-subset/,
  },
  {
    name: 'witness-null-sentinel',
    why: '把裸实例当 witness → 反例恰好是 null 时会被当成「没有反例」',
    file: 'src/verdict.mjs',
    from: '    witness: found.witness ?? null,',
    to: '    witness: found.witness ? found.witness.instance : null,',
    test: 'test/verdict.test.mjs',
    expect: /反例恰好是 null/,
  },
  {
    name: 'contain-ignores-b-side-blocking',
    why: '不再因为 B 侧未建模而弃权 → 该弃权的地方会给出假结论',
    file: 'src/contain.mjs',
    from: '  if (b.blocking.length > 0) {',
    to: '  if (false) {',
    test: 'test/verdict.test.mjs',
    expect: /unmodeled-superset/,
  },
  {
    name: 'oneof-unsound-exclusion',
    why: '退回「其余分支不能被蕴含就算排除」的旧判据 → number ⊆ oneOf[number,integer] 会被误判成立',
    file: 'src/contain.mjs',
    from: '    if (!disjoint) {',
    to: '    if (false) {',
    test: 'test/contain.test.mjs',
    expect: /其余分支类型不相交/,
  },
  {
    name: 'satisfiable-skips-length-range',
    why: '空真检测漏掉「minLength 大于 maxLength」→ 不可满足的新版会被当成正常收窄，CP016 消失',
    file: 'src/schema.mjs',
    from: '  if (node.minLength !== undefined && node.maxLength !== undefined && node.minLength > node.maxLength) {',
    to: '  if (false) {',
    test: 'test/verdict.test.mjs',
    expect: /unsatisfiable-side/,
  },
  {
    name: 'satisfiable-skips-false-schema',
    why: '布尔 false 不再被认成不可满足 → 空真那条路整个失守',
    file: 'src/schema.mjs',
    from: "  if (node.kind === 'false') return { ok: false, reason: '布尔 schema false 拒绝一切实例' };",
    to: '  if (false) return { ok: false, reason: "布尔 schema false 拒绝一切实例" };',
    test: 'test/schema.test.mjs',
    expect: /空真检测/,
  },
  {
    name: 'reason-rule-uses-root',
    why: '归因回到根节点 → 嵌套字段的可空性移除会被错报成泛泛的「类型被收窄」',
    file: 'src/verdict.mjs',
    from: '  const aNode = nodeAt(acceptSide, first.path) ?? acceptSide;',
    to: '  const aNode = acceptSide;',
    test: 'test/verdict.test.mjs',
    expect: /nullable-removed/,
  },
  {
    name: 'role-ignored',
    why: '永远按请求方向判定 → 响应侧的破坏会被判成兼容',
    file: 'src/verdict.mjs',
    from: "  const relevantKey = role === 'request' ? 'forward' : 'backward';",
    to: "  const relevantKey = 'forward';",
    test: 'test/verdict.test.mjs',
    expect: /response-widened|角色翻转/,
  },
  {
    name: 'exit-unknown-as-zero',
    why: '把「无法判定」的退出码改成 0 → CI 会把弃权当绿灯',
    file: 'src/verdict.mjs',
    from: '  unknown: 3,',
    to: '  unknown: 0,',
    test: 'test/cli.test.mjs',
    expect: /无法判定/,
  },
];

function runTests(file) {
  const r = spawnSync(process.execPath, ['--test', file], { cwd: ROOT, encoding: 'utf8', env: cleanEnv() });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

// 开工前把每个会被改的文件原样存一份。退出时逐字节比对，
// 只要有一个不一样就说明中途出了岔子（被 kill、被并发覆盖），从快照恢复并报错。
// 光靠每个变异的 finally 不够：进程被 SIGKILL 时 finally 根本不会执行。
const SNAPSHOT = new Map();
for (const m of MUTATIONS) {
  if (!SNAPSHOT.has(m.file)) SNAPSHOT.set(m.file, readFileSync(join(ROOT, m.file), 'utf8'));
}
const residue = [];
process.on('exit', () => {
  for (const [file, text] of SNAPSHOT) {
    const path = join(ROOT, file);
    let now;
    try {
      now = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    if (now !== text) {
      writeFileSync(path, text);
      residue.push(file);
    }
  }
  try {
    unlinkSync(LOCK);
  } catch {
    /* 锁已经没了就算了 */
  }
  if (residue.length > 0) {
    process.stderr.write(`\n!! 退出时发现源码残留变异，已按快照恢复：${residue.join(' ')}\n`);
    process.exitCode = 1;
  }
});

if (process.argv.includes('--list')) {
  for (const m of MUTATIONS) process.stdout.write(`${m.name.padEnd(32)} ${m.why}\n`);
  process.exit(0);
}

// ① 基线必须全绿。基线不绿，后面每个变异都会「红」，全都会被算成抓住。
//
// 这里**故意不跑** test/docs.test.mjs：它验的是「README 的示例输出与真实输出逐字节一致」，
// 而变异期间 src/ 正被改写，输出必然不一致 —— 那 5 条用例在变异窗口里结构性必红，
// 跑进来只会把基线卡死，抓不到任何东西。它不是被跳过，是被别的门负责：
// check:readme 在**源码干净**时验它，mutate 在**源码被改**时只验行为。
// 所以下面的数字是 7 个文件的和，不是 `npm test` 的和 —— 文案必须写清楚是哪一个，
// 否则屏幕上会「109」配「npm test」，那是两个不同的数（铁律 25 / 62）。
const BASELINE_FILES = [
  'test/schema.test.mjs', 'test/eval.test.mjs', 'test/contain.test.mjs',
  'test/witness.test.mjs', 'test/verdict.test.mjs', 'test/cli.test.mjs', 'test/rules.test.mjs',
];
process.stdout.write(`基线检查（${BASELINE_FILES.length} 个行为测试文件，不含 docs.test.mjs）… `);
const base = spawnSync(process.execPath, ['--test', ...BASELINE_FILES], { cwd: ROOT, encoding: 'utf8', env: cleanEnv() });
if (base.status !== 0) {
  process.stdout.write('不绿\n');
  process.stdout.write(`${base.stdout}\n${base.stderr}\n`);
  process.exit(1);
}
const passLine = /# pass (\d+)/.exec(base.stdout);
process.stdout.write(`绿（${passLine ? passLine[1] : '?'} 条用例）\n`);
process.stdout.write('（docs.test.mjs 的 README 逐字节对账由 `npm run check:readme` 负责，见上方注释）\n\n');

let caught = 0;
const survived = [];

for (const m of MUTATIONS) {
  const path = join(ROOT, m.file);
  const original = readFileSync(path, 'utf8');
  if (!original.includes(m.from)) {
    process.stdout.write(`?? ${m.name.padEnd(32)} 变异点没找到（${m.file}）\n`);
    survived.push(`${m.name}:变异点不存在`);
    continue;
  }
  try {
    writeFileSync(path, original.replace(m.from, m.to));
    const r = runTests(m.test);
    if (r.code === 0) {
      process.stdout.write(`存活 ${m.name.padEnd(32)} 测试没红 —— 这条变异没被覆盖\n`);
      survived.push(`${m.name}:测试仍全绿`);
    } else if (!m.expect.test(r.out)) {
      process.stdout.write(`错红 ${m.name.padEnd(32)} 红了，但不是红在预期用例上\n`);
      survived.push(`${m.name}:红错了地方`);
    } else {
      caught += 1;
      process.stdout.write(`抓住 ${m.name.padEnd(32)} ${m.why}\n`);
    }
  } finally {
    writeFileSync(path, original);
  }
}

process.stdout.write(`\n${caught}/${MUTATIONS.length} 个变异被抓住\n`);
if (survived.length > 0) {
  process.stdout.write(`未抓住：${survived.join('；')}\n`);
  process.exitCode = 1;
}
