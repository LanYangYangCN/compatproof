// 渲染。文本输出是给屏幕看的，JSON 输出是给 CI 看的 —— 两者都由同一份结果对象生成，
// 不存在「文本里说的和 JSON 里的不一样」的可能。

import { VERSION } from './version.mjs';

const VERDICT_NOTE = {
  compatible: '兼容',
  breaking: '破坏',
  unknown: '无法判定',
};

const CLASS_NOTE = {
  equivalent: '两个方向的包含都成立',
  widening: '新版接受得更多',
  narrowing: '新版接受得更少',
  incomparable: '既放宽了又收紧了',
  unknown: '有一侧无法判定',
};

const STATUS_NOTE = {
  yes: '已证明',
  no: '有可复核反例',
  unknown: '无法判定',
};

function pad(s, n) {
  const len = [...String(s)].length;
  return String(s) + ' '.repeat(Math.max(0, n - len));
}

function statusNote(d) {
  if (d.status === 'yes') return STATUS_NOTE.yes;
  if (d.status === 'no') return STATUS_NOTE.no;
  // 整条判定被跳过（递归 $ref、draft-04 布尔形态）时，屏幕上要写真正的原因。
  // 这条曾经落到「判否，但造不出可复核反例」上 —— 那是在说另一个故事。
  if (d.undecided) return `无法判定：${d.why}`;
  if (d.blocked.length > 0) return `超集一侧含未建模关键字：${d.blocked.map((b) => b.keyword).join('、')}`;
  return '判否，但造不出可复核反例';
}

function renderWitness(result) {
  if (!result.witness) return [];
  // 反例的方向跟着角色走：请求侧是「旧版接受、新版拒绝」，
  // 响应侧反过来是「新版会产生、旧版不认」。标题写死了就是在骗人。
  const request = result.role === 'request';
  const lines = [];
  lines.push('');
  lines.push(request ? '反例（已复核：旧版接受，新版拒绝）' : '反例（已复核：新版产生，旧版不认）');
  lines.push(`  ${JSON.stringify(result.witness.instance)}`);
  const dir = request ? result.directions.forward : result.directions.backward;
  const reasons = dir.rejectedBecause ?? [];
  for (const r of reasons.slice(0, 3)) {
    lines.push(`  ${request ? '新版拒绝' : '旧版不认'}：${r.path}  ${r.why}`);
  }
  return lines;
}

function renderProof(result) {
  const dir = result.role === 'request' ? result.directions.forward : result.directions.backward;
  if (dir.status !== 'yes') return [];
  const lines = [];
  lines.push('');
  lines.push(`证明（${dir.label} 为什么成立）`);
  const shown = dir.proof.slice(0, 14);
  for (const t of shown) lines.push(`  ${t}`);
  if (dir.proof.length > shown.length) lines.push(`  … 共 ${dir.proof.length} 条`);
  return lines;
}

export function renderText(result) {
  const lines = [];
  lines.push(`compatproof ${VERSION}`);
  lines.push(`对比    ${result.oldName} → ${result.newName}     角色 ${result.role}`);
  lines.push('');
  lines.push(`结论    ${result.verdict} — ${VERDICT_NOTE[result.verdict]}（退出码 ${result.exitCode}）`);
  lines.push(`分类    ${result.classification}   ${CLASS_NOTE[result.classification]}`);
  lines.push('');
  lines.push('方向');
  for (const key of ['forward', 'backward']) {
    const d = result.directions[key];
    lines.push(`  ${pad(d.label, 26)} ${pad(d.status, 8)} ${statusNote(d)}`);
  }

  lines.push(...renderWitness(result));
  lines.push(...renderProof(result));

  if (result.findings.length > 0) {
    lines.push('');
    lines.push(`发现（${result.findings.length}）`);
    for (const f of result.findings) {
      lines.push(`  ${pad(f.severity, 7)} ${f.code}  ${f.detail}`);
    }
  }

  if (result.notes.length > 0) {
    lines.push('');
    lines.push('备注');
    for (const n of result.notes) lines.push(`  ${n}`);
  }

  return `${lines.join('\n')}\n`;
}

export function renderJson(result) {
  return `${JSON.stringify({ tool: 'compatproof', version: VERSION, ...result }, null, 2)}\n`;
}
