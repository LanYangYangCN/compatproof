// README 里的每个 console 块都必须能被真跑出来，逐字节相同。
//
// 为什么逐字节：文档里的示例只有两种失败模式 —— 「跑不出来」和「跑得出来但不是程序输出的」。
// 后者更危险，因为它看起来完全正常。手抄一遍是证明不了任何事情的。
//
// 用法：
//   node scripts/check-readme-commands.mjs          校验
//   node scripts/check-readme-commands.mjs --write  用真实输出重写 README

import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cleanEnv } from './lib/clean-env.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const README = join(ROOT, 'README.md');
const WRITE = process.argv.includes('--write');

const lines = readFileSync(README, 'utf8').split('\n');

// 收集 console 块：记录围栏起始行号与内容
const blocks = [];
for (let i = 0; i < lines.length; i += 1) {
  if (!/^```console\s*$/.test(lines[i])) continue;
  let j = i + 1;
  while (j < lines.length && !/^```\s*$/.test(lines[j])) j += 1;
  if (j >= lines.length) {
    process.stderr.write(`README 第 ${i + 1} 行的 console 块没有闭合\n`);
    process.exit(1);
  }
  blocks.push({ start: i, end: j, body: lines.slice(i + 1, j) });
  i = j;
}

if (blocks.length === 0) {
  process.stderr.write('README 里一个 console 块都没有 —— 这本身就是问题\n');
  process.exit(1);
}

const results = [];
const rewrites = [];

for (const b of blocks) {
  const [cmdLine, ...expectedLines] = b.body;
  const m = /^\$ (.+)$/.exec(cmdLine ?? '');
  if (!m) {
    results.push({ ok: false, cmd: cmdLine, why: 'console 块第一行必须是 `$ 命令`' });
    continue;
  }
  const cmd = m[1];
  // 允许 `VAR=value cmd` 这种前缀（文档测试的递归保护要用）
  if (!/^([A-Z_][A-Z0-9_]*=\S+ +)*(node |npm |compatproof )/.test(cmd)) {
    results.push({ ok: false, cmd, why: '命令必须从 node / npm / compatproof 开头（可以带 VAR=value 前缀）' });
    continue;
  }
  // 自引用闸：README 里如果放一条「运行本脚本」的命令，它会无限递归 ——
  // 实测把整台机器的进程跑满了两分钟才被杀掉。文档不能自己证明自己，
  // 这一道的输出只能在文档里用文字描述。
  if (cmd.includes('check-readme-commands')) {
    results.push({ ok: false, cmd, why: 'console 块里不能运行 check-readme-commands 自己（会无限递归）' });
    continue;
  }
  const r = spawnSync('sh', ['-c', cmd], { cwd: ROOT, encoding: 'utf8', env: cleanEnv() });
  const actual = r.stdout ?? '';
  const expected = expectedLines.length === 0 ? '' : `${expectedLines.join('\n')}\n`;
  const ok = actual === expected;
  results.push({ ok, cmd, actual, expected, code: r.status });
  if (!ok) {
    rewrites.push({ start: b.start, end: b.end, cmd, actual });
  }
}

if (WRITE) {
  // 从后往前替换，避免行号偏移
  const out = lines.slice();
  for (const w of rewrites.sort((x, y) => y.start - x.start)) {
    const body = [`$ ${w.cmd}`, ...w.actual.replace(/\n$/, '').split('\n')];
    if (w.actual === '') body.length = 1;
    out.splice(w.start + 1, w.end - w.start - 1, ...body);
  }
  writeFileSync(README, out.join('\n'));
  process.stdout.write(`已重写 ${rewrites.length} 个 console 块\n`);
  process.exit(0);
}

let bad = 0;
for (const r of results) {
  if (r.ok) {
    process.stdout.write(`OK   ${r.cmd}\n`);
    continue;
  }
  bad += 1;
  process.stdout.write(`FAIL ${r.cmd}\n`);
  if (r.why) {
    process.stdout.write(`     ${r.why}\n`);
    continue;
  }
  process.stdout.write(`     退出码 ${r.code}\n`);
  const exp = (r.expected ?? '').split('\n');
  const act = (r.actual ?? '').split('\n');
  const n = Math.max(exp.length, act.length);
  for (let i = 0; i < n; i += 1) {
    if (exp[i] === act[i]) continue;
    process.stdout.write(`     第 ${i + 1} 行不一致\n`);
    process.stdout.write(`       期望: ${JSON.stringify(exp[i])}\n`);
    process.stdout.write(`       实际: ${JSON.stringify(act[i])}\n`);
    break;
  }
}

process.stdout.write(`\n${results.length - bad}/${results.length} 个 console 块与真实输出一致\n`);
process.exitCode = bad === 0 ? 0 : 1;
