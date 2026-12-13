// 演示：六个真实形态的破坏 / 兼容判定，外加一次规则表自检。
//
// 这个脚本同时是「文档示例的生成器」：README 里的 console 块由 npm run check:readme
// 与这里的真实输出逐字节比对，抄错一个字都会红。

import { compare, renderText } from '../src/index.mjs';
import { runAllWitnesses, mutationWitnesses, fixtureWitnesses } from './witnesses.mjs';
import { RULES } from '../src/rules.mjs';

const line = (s = '') => process.stdout.write(`${s}\n`);

function brief(title, result, note) {
  line(`— ${title}`);
  line(`  ${result.verdict.padEnd(11)} ${result.classification.padEnd(12)} 退出码 ${result.exitCode}   ${result.findings.map((f) => f.code).join(' ')}`);
  if (result.witness) line(`  反例 ${JSON.stringify(result.witness.instance)}`);
  if (note) line(`  ${note}`);
  line();
}

line('compatproof 演示 —— 判定「旧版接受的实例，新版还接受吗」');
line();

line('① 收窄：枚举里删掉一个取值（最常见的破坏）');
const r1 = compare({
  old: { type: 'object', properties: { currency: { type: 'string', enum: ['USD', 'EUR', 'JPY'] } }, required: ['currency'] },
  new: { type: 'object', properties: { currency: { type: 'string', enum: ['USD', 'EUR'] } }, required: ['currency'] },
  oldName: 'v1', newName: 'v2',
});
brief('currency: enum 三选二', r1);

line('② 收窄：把可选字段改成必填');
const r2 = compare({
  old: { type: 'object', properties: { id: { type: 'string' }, traceId: { type: 'string' } }, required: ['id'] },
  new: { type: 'object', properties: { id: { type: 'string' }, traceId: { type: 'string' } }, required: ['id', 'traceId'] },
  oldName: 'v1', newName: 'v2',
});
brief('traceId 变必填', r2);

line('③ 收窄：去掉可空性（null 从类型并集里消失）');
const r3 = compare({
  old: { type: 'object', properties: { nickname: { type: ['string', 'null'] } } },
  new: { type: 'object', properties: { nickname: { type: 'string' } } },
  oldName: 'v1', newName: 'v2',
});
brief('nickname 不再接受 null', r3);

line('④ 响应侧变宽：同一个改动，换个角色就是破坏');
const r4 = compare({
  old: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
  new: { type: 'object', properties: { id: { type: 'string' }, debug: { type: 'string' } }, additionalProperties: false },
  role: 'response', oldName: 'v1', newName: 'v2',
});
brief('响应多了 debug 字段', r4, '客户端只认得旧的形状：多出来的字段同样是破坏。');

line('⑤ 放宽：新版接受得更多，请求侧安全');
const r5 = compare({
  old: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'closed'] } } },
  new: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'closed', 'archived'] } } },
  oldName: 'v1', newName: 'v2',
});
brief('status 多了一个取值', r5, '注意 CP021：同一个改动在响应侧就是破坏。');

line('⑥ 弃权：超集一侧有我没建模的关键字');
const r6 = compare({
  old: { type: 'object', properties: { id: { type: 'integer' } } },
  new: { type: 'object', properties: { id: { type: 'integer' } }, patternProperties: { '^x-': { type: 'string' } } },
  oldName: 'v1', newName: 'v2',
});
brief('新版加了 patternProperties', r6, '缺依据时给退出码 3，不给绿灯 —— 这是这个工具唯一诚实的选项。');

line('完整报告长这样（①的原文输出）：');
line();
for (const l of renderText(r1).trimEnd().split('\n')) line(`  ${l}`);
line();

// 规则表自检：不存在「声明了但从未触发过」的规则。
const rows = runAllWitnesses();
const mutation = mutationWitnesses();
line('规则表自检');
line(`  规则 ${RULES.length} 条 / 夹具见证 ${rows.length} 条 / 变异见证 ${mutation.length} 条`);
line(`  夹具见证全部真的触发：${rows.every((r) => r.emitted) ? '是' : '否'}`);
line(`  夹具 ${fixtureWitnesses().size} 个，无孤儿、无缺失`);
line(`  只靠变异触发的规则：${mutation.map((m) => `${m.code}(${m.name})`).join('、')}`);
