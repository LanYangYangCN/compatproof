import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { compare, EXIT } from './verdict.mjs';
import { renderText, renderJson } from './report.mjs';
import { RULES } from './rules.mjs';
import { SchemaError } from './schema.mjs';
import { VERSION } from './version.mjs';

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

const USAGE = `compatproof ${VERSION} — 用集合包含判定 API schema 兼容性

用法
  compatproof check <成对文档.json> [--role request|response] [--json]
  compatproof check --from <旧.json> --to <新.json> [--role ...] [--json]
  compatproof rules [--json]

成对文档
  { "role": "request", "old": { ... }, "new": { ... } }

选项
  --role request    旧版接受的请求必须仍被新版接受（默认）
  --role response   新版产生的响应必须仍在旧版的形状里
  --sweep-max N     反例枚举的候选上限（默认 20000）
  --json            输出机器可读的完整结果

退出码
  0  兼容（包含关系已证明）
  1  破坏（有已复核反例）
  3  无法判定（缺依据，不给绿灯）
  2  用法或输入错误
`;

function parseArgs(argv) {
  const flags = { command: null, pair: null, from: null, to: null, role: 'request', roleGiven: false, json: false, sweepMax: 20000, help: false, version: false };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') flags.help = true;
    else if (a === '--version' || a === '-v') flags.version = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--role') {
      const v = argv[++i];
      if (v !== 'request' && v !== 'response') throw new UsageError(`--role 只能是 request 或 response，收到 ${JSON.stringify(v)}`);
      flags.role = v;
      flags.roleGiven = true;
    } else if (a === '--from') flags.from = argv[++i];
    else if (a === '--to') flags.to = argv[++i];
    else if (a === '--sweep-max') {
      const v = Number(argv[++i]);
      if (!Number.isInteger(v) || v <= 0) throw new UsageError(`--sweep-max 需要正整数，收到 ${JSON.stringify(argv[i])}`);
      flags.sweepMax = v;
    } else if (a.startsWith('-')) throw new UsageError(`未知选项 ${a}`);
    else rest.push(a);
  }
  if (rest.length > 0) {
    flags.command = rest[0];
    if (rest.length > 1) flags.pair = rest[1];
    if (rest.length > 2) throw new UsageError(`多余的参数：${rest.slice(2).join(' ')}`);
  }
  return flags;
}

export function pairFromDocument(raw, name = 'pair') {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new UsageError('成对文档必须是一个 JSON 对象');
  }
  if (!('old' in raw)) throw new UsageError('成对文档缺少 old 字段');
  if (!('new' in raw)) throw new UsageError('成对文档缺少 new 字段');
  const role = raw.role ?? 'request';
  if (role !== 'request' && role !== 'response') {
    throw new UsageError(`role 只能是 request 或 response，收到 ${JSON.stringify(role)}`);
  }
  return {
    old: raw.old,
    new: raw.new,
    role,
    oldName: raw.oldName ?? `${name}.old`,
    newName: raw.newName ?? `${name}.new`,
  };
}

function readJson(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    throw new UsageError(`读不了 ${file}：${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(`${file} 不是合法 JSON：${e.message}`);
  }
}

export function loadPair(file) {
  return pairFromDocument(readJson(file), basename(file));
}

export function run(argv = []) {
  const out = [];
  const err = [];
  try {
    const flags = parseArgs(argv);
    if (flags.help) return { code: 0, out: USAGE, err: '' };
    if (flags.version) return { code: 0, out: `compatproof ${VERSION}\n`, err: '' };

    if (flags.command === 'rules') {
      const lines = [`compatproof ${VERSION}`, `${RULES.length} 条规则`, ''];
      const width = Math.max(...RULES.map((r) => r.code.length));
      for (const r of RULES) {
        lines.push(`  ${r.code.padEnd(width)}  ${r.severity.padEnd(7)}  ${r.title}`);
      }
      return { code: 0, out: `${lines.join('\n')}\n`, err: '' };
    }

    if (flags.command !== 'check') {
      if (flags.command === null) throw new UsageError('缺少命令（check 或 rules）');
      throw new UsageError(`未知命令 ${flags.command}`);
    }

    let pair;
    if (flags.pair) {
      if (flags.from || flags.to) throw new UsageError('成对文档和 --from/--to 只能用一种');
      pair = loadPair(flags.pair);
    } else {
      if (!flags.from || !flags.to) throw new UsageError('需要成对文档，或同时给 --from 与 --to');
      pair = {
        old: readJson(flags.from),
        new: readJson(flags.to),
        role: flags.role,
        oldName: basename(flags.from),
        newName: basename(flags.to),
      };
    }

    const result = compare({
      old: pair.old,
      new: pair.new,
      role: flags.roleGiven ? flags.role : pair.role,
      oldName: pair.oldName,
      newName: pair.newName,
      sweepMax: flags.sweepMax,
    });

    out.push(flags.json ? renderJson(result) : renderText(result));
    return { code: result.exitCode, out: out.join(''), err: err.join('') };
  } catch (e) {
    if (e instanceof UsageError) {
      return { code: 2, out: '', err: `compatproof: ${e.message}\n试一下 compatproof --help\n` };
    }
    if (e instanceof SchemaError) {
      const where = e.where ? `（位置 ${e.where}）` : '';
      return { code: 2, out: '', err: `compatproof: schema 不合法：${e.message}${where}\n` };
    }
    throw e;
  }
}

export function main(argv = process.argv.slice(2)) {
  const r = run(argv);
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  process.exitCode = r.code;
  return r.code;
}

export { EXIT };
