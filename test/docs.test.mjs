import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// 文档测试只做一件事：README 里每个 console 块都必须与真实执行逐字节相同。
// 断言的是「这个脚本退出码 0」，不是「README 里有 console 这个词」——
// 后者在任何情况下都会过，等于没测。
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README = readFileSync(join(ROOT, 'README.md'), 'utf8');

// README 里有一条「跑全部测试」的示例命令，它会加载本文件，
// 本文件又会去跑 README 校验、后者再跑那条命令 —— 无限递归。
// 实测把机器跑满了 132 秒，还顺带让并发的变异测试互相踩坏了一个源文件。
// 所以子进程里显式跳过这一条，父进程照常校验。
const IN_README = process.env.COMPATPROOF_README_SELF === '1';

test('README 的每个 console 块都能跑出逐字节相同的输出', { skip: IN_README ? '在 README 示例命令的子进程里运行，跳过递归' : false }, () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-readme-commands.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  const m = /(\d+)\/(\d+) 个 console 块与真实输出一致/.exec(r.stdout);
  assert.notEqual(m, null, '校验脚本没有给出对账行');
  assert.equal(m[1], m[2], '有 console 块不一致');
  assert.ok(Number(m[2]) >= 10, `只校验了 ${m[2]} 个块，太少了`);
});

test('README 没有自引用的 console 块（会无限递归）', () => {
  const blocks = README.split('\n').filter((l) => l.startsWith('$ '));
  const selfRef = blocks.filter((l) => l.includes('check-readme-commands'));
  assert.deepEqual(selfRef, []);
});

test('README 声明的规则数与规则表一致', () => {
  for (let i = 1; i <= 21; i += 1) {
    assert.match(README, new RegExp(`\\| CP0${String(i).padStart(2, '0')} \\|`), `README 规则表缺 CP0${i}`);
  }
  assert.doesNotMatch(README, /\| CP022 \|/);
});

test('README 的退出码表与 EXIT 常量一致', async () => {
  const { EXIT } = await import('../src/index.mjs');
  assert.match(README, new RegExp(`\\\`${EXIT.compatible}\\\` \\| 兼容`));
  assert.match(README, new RegExp(`\\\`${EXIT.breaking}\\\` \\| 破坏`));
  assert.match(README, new RegExp(`\\\`${EXIT.unknown}\\\` \\| 无法判定`));
});

test('ARCHITECTURE.md 存在且说明了方向不对称与两条降级规则', () => {
  const a = readFileSync(join(ROOT, 'ARCHITECTURE.md'), 'utf8');
  assert.match(a, /方向不对称/);
  assert.match(a, /CP005/);
  assert.match(a, /CP006/);
  assert.match(a, /双严格复核/);
});
