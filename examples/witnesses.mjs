// 规则见证注册表。
//
// 规则表里每条规则都写了一个 `witness`，这里是把它兑现的地方：
// `fixture:名字` → 读 examples/fixtures/名字.json 真跑一遍，看那条 code 有没有出现在 findings 里。
// `mutation:名字` → 只有变异测试能触发，这里**不假装能跑**，显式列为 mutation-only。
//
// 为什么要有这一层：规则表是声明，声明和实现之间最容易长出来的东西是「永远不会触发的规则」。
// 一个永远不会触发的规则比没有规则更糟 —— 它让读者以为这里被检查过了。

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { compare } from '../src/index.mjs';
import { RULES } from '../src/rules.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, 'fixtures');

export function fixtureNames() {
  return readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
}

export function fixture(name) {
  const file = join(FIXTURE_DIR, `${name}.json`);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new Error(`没有这个夹具：${name}（找的是 ${file}）`);
  }
  return JSON.parse(text);
}

export function runFixture(name, opts = {}) {
  const doc = fixture(name);
  return compare({
    old: doc.old,
    new: doc.new,
    role: doc.role ?? 'request',
    oldName: doc.oldName ?? `${name}.old`,
    newName: doc.newName ?? `${name}.new`,
    ...opts,
  });
}

// 规则表 → 见证表。同一个夹具可以见证多条规则（enum-narrowed 同时见证 CP001 和 CP007）。
export function witnessTable() {
  const rows = [];
  for (const r of RULES) {
    const [kind, name] = String(r.witness ?? '').split(':');
    rows.push({ code: r.code, kind, name: name ?? '', severity: r.severity });
  }
  return rows;
}

export function fixtureWitnesses() {
  const out = new Map();
  for (const row of witnessTable()) {
    if (row.kind !== 'fixture') continue;
    if (!out.has(row.name)) out.set(row.name, []);
    out.get(row.name).push(row.code);
  }
  return out;
}

export function mutationWitnesses() {
  return witnessTable().filter((r) => r.kind === 'mutation');
}

// 真跑每条 fixture 见证，回报「这条规则有没有真的被触发」。
export function runAllWitnesses() {
  const results = [];
  for (const [name, codes] of fixtureWitnesses()) {
    let result;
    let error = null;
    try {
      result = runFixture(name);
    } catch (e) {
      error = e.message;
    }
    const emitted = new Set(error ? [] : result.findings.map((f) => f.code));
    for (const code of codes) {
      results.push({
        code,
        fixture: name,
        verdict: error ? null : result.verdict,
        exitCode: error ? null : result.exitCode,
        emitted: emitted.has(code),
        error,
      });
    }
  }
  return results;
}

// 反向检查：有没有哪个夹具在表里根本没被引用（孤儿夹具），
// 或者哪条规则压根没写 witness（漏登记）。
export function audit() {
  const declared = new Set(fixtureNames());
  const used = new Set([...fixtureWitnesses().keys()]);
  const orphanFixtures = [...declared].filter((n) => !used.has(n)).sort();
  const missingFixtures = [...used].filter((n) => !declared.has(n)).sort();
  const noWitness = RULES.filter((r) => !r.witness).map((r) => r.code);
  const badKind = RULES.filter((r) => !/^(fixture|mutation):/.test(String(r.witness ?? ''))).map((r) => r.code);
  return { orphanFixtures, missingFixtures, noWitness, badKind };
}
