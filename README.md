# compatproof

判定「旧版接受的请求，新版还接受吗」—— 用**集合包含判定 + 可复核反例**，而不是逐条规则比对。

零依赖 · 离线可跑 · 纯 Node ESM · MIT

```console
$ node bin/compatproof.mjs check examples/fixtures/enum-narrowed.json
compatproof 0.1.0
对比    v1 → v2     角色 request

结论    breaking — 破坏（退出码 1）
分类    narrowing   新版接受得更少

方向
  v1 ⊆ v2                    no       有可复核反例
  v2 ⊆ v1                    yes      已证明

反例（已复核：旧版接受，新版拒绝）
  {"currency":"JPY"}
  新版拒绝：/currency  不在 enum ["USD","EUR"] 里

发现（2）
  error   CP001  v1 ⊆ v2 不成立：存在旧版接受、新版拒绝的实例。
  error   CP007  新版 enum / const 里少了旧版允许的取值。
```

## 痛点

API schema 的破坏性变更检测，市面上的工具几乎都是「规则表」：枚举删值一条、必填新增一条、类型收窄一条，每条规则一个 `if`。这类工具能覆盖常见形态，但有三个结构性缺陷：

1. **漏报**：规则表写不下的组合就报不出来。`allOf` 叠三层、`oneOf` 的分支互斥、`additionalProperties` 与 `required` 交叉 —— 每多一种组合，规则表就要多一个分支，而漏掉的那个分支不会有任何提示。
2. **误报**：报了「可能破坏」，但给不出一个具体实例。用户拿到一句「`currency` 的 enum 变窄了，可能影响旧客户端」，还得自己构造请求去验证。误报多了，工具就被关掉了。
3. **说不清方向**：请求方向和响应方向的包含关系是**反的**。同一个改动，请求侧可能是安全的放宽，响应侧就是破坏。按规则表比对时这两件事长得一模一样。

`compatproof` 换一个判据：不比对规则，直接判定

> **旧版接受的实例集合 ⊆ 新版接受的实例集合** 是否成立。

- 成立 → `compatible`，并打印证明：哪几条约束蕴含成立。
- 不成立 → `breaking`，并给出一个**已复核的反例实例**：旧版接受、新版拒绝，两侧都过严格验证器。
- 判不了 → `unknown`，退出码 3。**缺依据时不给绿灯。**

## 为什么不是 schema diff

| 工具 | 判据 | 给出反例 | 三值 | 方向敏感 |
| --- | --- | --- | --- | --- |
| `openapi-diff` / `oasdiff` 一类 | 规则表比对 | 否（只给路径和描述） | 否（二值） | 部分（区分 request / response 但共用同一套规则） |
| `json-schema-diff` 一类 | 结构差异 | 否 | 否 | 否 |
| `sqlsure` | 规则表（FANOUT / CHASM / ADDITIVITY…） | 否 | 否 | 不适用（SQL 侧） |
| `pnueli` | 显式状态模型检查 | 是（最小反例轨迹） | 否 | 不适用（并发侧） |
| `throttlekit` | 闭式上界推导 | 否 | 否 | 不适用（限流侧） |
| **compatproof** | **集合包含判定** | **是（已双严格复核）** | **是（yes / no / unknown）** | **是（`--role` 决定哪边是超集）** |

上表里前五个都是真实存在的近邻，它们的共同点是「按规则表比对」。这不是说规则表不好 —— 规则表在**可解释性**上更强。但规则表的覆盖率是手写的，而集合包含的覆盖率是判定出来的：只要两个 schema 落在建模子集里，结论就与「有没有人为这个组合写规则」无关。

## 判定模型

### 三值，不是二值

```
yes      包含关系已证明：逐条约束蕴含成立，且系统枚举没找到反例
no       有可复核反例：一个具体实例，旧版接受、新版拒绝
unknown  我没有依据：不折进 yes，也不折进 no
```

`unknown` 不是「大概不行」。把 `unknown` 折进 `no` 会产生大量误报，把 `unknown` 折进 `yes` 会产生假绿灯 —— 后者更致命，所以退出码是 3 而不是 0。

### 方向不对称

归一化只会**丢**约束，不会凭空造约束。由此得到一条单调性，它是整个判定正确性的地基：

| 丢掉的是哪一侧的约束 | 集合怎么变 | 对 `A ⊆ B` 的影响 | 处理方式 |
| --- | --- | --- | --- |
| A（子集侧）不认识的关键字 | A 变大 | 更难成立 | **可以安静忽略**：忽略后仍成立，就一定真成立 |
| B（超集侧）不认识的关键字 | B 变大 | 更容易成立 | **必须弃权**：忽略后成立，可能只是假的 |

所以 `patternProperties`、`if-then-else`、`unevaluated*` 这些关键字出现在 A 侧时判定照常进行，出现在 B 侧时直接 `unknown`。这条不对称性在代码里是 `contain.mjs` 里两个不同的分支，不是一个开关。

### 反例：双来源 + 双严格复核

反例有两个来源，产出的都只是**候选**：

- `propose()`：照着 B 的每条未蕴含约束定向合成（B 要求但 A 不要求的字段、B 更紧的边界值、B 关闭 `additionalProperties` 时塞一个未声明字段）；
- `sweep()`：两侧关键字的边界值单点系统枚举，机械广覆盖。

候选必须过 `verifyWitness` 才算反例：**在 A 上严格接受**（且 A 侧没有未建模关键字）、**在 B 上严格拒绝**（且 B 侧没有未建模关键字）。推理器可以弱，验证器不能 —— 这一关是「说破坏就必须给得出反例」的兑现处。

### 两条方向相反的降级规则

这两条很容易搞混，所以在 `verdict.mjs` 的文件头就写死了：

| 情况 | 处理 | 为什么 |
| --- | --- | --- |
| 推理器判**否**，但造不出可复核反例 | 退回**弃权**（CP005，退出码 3） | 没有反例就不说破坏。误报比漏报更致命 |
| 推理器判**是**，但枚举找到可复核反例 | 判**破坏** + 报冲突（CP006，退出码 1） | 反例是硬证据，推理器是可能写错的代码 |

第二条同时是推理器的自检：CP006 出现就说明推理器有 bug，要当缺陷查。

### 空真不是兼容

不可满足的 schema 包含于任何 schema，形式上成立，工程上没有意义（新版接受不到任何请求，当然是「兼容」的 —— 但它什么都干不了）。这种情况报 CP016 并弃权，不报兼容。

## 退出码

| 码 | 含义 | 什么时候出现 |
| --- | --- | --- |
| `0` | 兼容 | 包含关系已证明，且枚举没找到反例 |
| `1` | 破坏 | 有已复核反例 |
| `3` | 无法判定 | 缺依据（超集侧有未建模关键字 / 造不出可复核反例 / 递归 `$ref` / draft-04 布尔形态 / 旧版不可满足） |
| `2` | 用法或输入错误 | 参数不对、文件读不了、JSON 不合法、schema 不合法 |

`3` 单独占一个码，是为了让 CI 能区分「没问题」和「没检查」。把它并进 `0` 就是假绿灯。

## 21 条规则

每条规则都带一个 `witness` 字段，`npm run sync` 拿它**实跑**并断言该 code 真的出现在 findings 里 —— 规则表不是声明，是可执行的。

| 规则 | 级别 | 含义 |
| --- | --- | --- |
| CP001 | error | 新版本收窄：存在旧版接受、新版拒绝的实例 |
| CP002 | info | 包含关系已证明 |
| CP003 | error | 两个方向都不成立（不可比） |
| CP004 | abstain | 该方向无法判定（超集侧含未建模关键字） |
| CP005 | abstain | 判否但造不出可复核的反例 |
| CP006 | warn | 推理器与枚举冲突（推理器有 bug） |
| CP007 | error | 枚举取值被删掉 |
| CP008 | error | 新增必填字段 |
| CP009 | error | 未声明字段被收紧 |
| CP010 | error | 类型被收窄 |
| CP011 | error | 数值区间被收紧 |
| CP012 | error | 长度区间被收紧 |
| CP013 | error | 字段被移除且对象已关闭 |
| CP014 | error | 可空性被移除 |
| CP015 | info | 一侧是开放 schema |
| CP016 | warn | 某一侧接受不到任何实例 |
| CP017 | abstain | draft-04 的布尔型 exclusiveMinimum/Maximum |
| CP018 | abstain | 递归 `$ref` |
| CP019 | error | 响应侧变宽 |
| CP020 | error | 新增了只能验证、不能推理的约束 |
| CP021 | info | 另一侧不成立，但对本角色安全 |

```console
$ node bin/compatproof.mjs rules
compatproof 0.1.0
21 条规则

  CP001  error    新版本收窄：存在旧版接受、新版拒绝的实例
  CP002  info     包含关系已证明
  CP003  error    两个方向都不成立（不可比）
  CP004  abstain  该方向无法判定
  CP005  abstain  判否但造不出可复核的反例
  CP006  warn     推理器与枚举冲突
  CP007  error    枚举取值被删掉
  CP008  error    新增必填字段
  CP009  error    未声明字段被收紧
  CP010  error    类型被收窄
  CP011  error    数值区间被收紧
  CP012  error    长度区间被收紧
  CP013  error    字段被移除且对象已关闭
  CP014  error    可空性被移除
  CP015  info     一侧是开放 schema
  CP016  warn     某一侧接受不到任何实例
  CP017  abstain  draft-04 的布尔型 exclusiveMinimum/Maximum
  CP018  abstain  递归 $ref
  CP019  error    响应侧变宽
  CP020  error    新增了只能验证、不能推理的约束
  CP021  info     另一侧不成立，但对本角色安全
```

## 用法

```console
$ node bin/compatproof.mjs --help
compatproof 0.1.0 — 用集合包含判定 API schema 兼容性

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
```

两份独立的 schema 文件也可以直接比：

```console
$ node bin/compatproof.mjs check --from examples/schemas/order-v1.json --to examples/schemas/order-v2.json
compatproof 0.1.0
对比    order-v1.json → order-v2.json     角色 request

结论    breaking — 破坏（退出码 1）
分类    narrowing   新版接受得更少

方向
  order-v1.json ⊆ order-v2.json no       有可复核反例
  order-v2.json ⊆ order-v1.json yes      已证明

反例（已复核：旧版接受，新版拒绝）
  {"orderId":"aaaaaaaa","amount":0.5,"currency":"JPY"}
  新版拒绝：/currency  不在 enum ["USD","EUR"] 里

发现（2）
  error   CP001  order-v1.json ⊆ order-v2.json 不成立：存在旧版接受、新版拒绝的实例。
  error   CP007  新版 enum / const 里少了旧版允许的取值。
```

机器可读输出（`--json`）带上完整的方向状态、证明链、反例与拒绝原因，给 CI 用。下面用 `head` 截到前 20 行（截断是命令的一部分，不是手抄省略）：

```console
$ node bin/compatproof.mjs check examples/fixtures/type-narrowed.json --json | head -20
{
  "tool": "compatproof",
  "version": "0.1.0",
  "role": "request",
  "oldName": "v1",
  "newName": "v2",
  "verdict": "breaking",
  "exitCode": 1,
  "classification": "narrowing",
  "directions": {
    "forward": {
      "label": "v1 ⊆ v2",
      "prover": "no",
      "status": "no",
      "proof": [
        "/: type object ⊆ object",
        "//amount: type 不成立"
      ],
      "why": "字段 amount 的约束不成立：A 的类型 string|number 不包含于 B 的 string",
      "blocked": [],
```

弃权长这样 —— 注意两个方向都是 `unknown`，屏幕上写的是真正的原因：

```console
$ node bin/compatproof.mjs check examples/fixtures/unmodeled-superset.json
compatproof 0.1.0
对比    v1 → v2     角色 request

结论    unknown — 无法判定（退出码 3）
分类    unknown   有一侧无法判定

方向
  v1 ⊆ v2                    unknown  超集一侧含未建模关键字：patternProperties
  v2 ⊆ v1                    yes      已证明

发现（1）
  abstain CP004  v1 ⊆ v2 无法判定：B 侧含未建模关键字 patternProperties

备注
  v2/patternProperties: 关键字 patternProperties 不参与包含推理
```

## 五道质量门

`COMPATPROOF_README_SELF=1` 让文档测试在子进程里跳过自己 —— 否则这条命令会去跑 README 校验、后者又跑这条命令，无限递归。

```console
$ COMPATPROOF_README_SELF=1 node --test test/*.test.mjs 2>&1 | grep -E '^# (tests|pass|fail)'
# tests 114
# pass 113
# fail 0
```

```console
$ node scripts/check-rules-sync.mjs
OK   01 规则编号连续且不重复                                     21 条，CP001..CP021
OK   02 每条规则的 severity / title / detail / witness 都齐全  21 条全部齐全
OK   03 每条规则在 src/ 都有发射点（无僵尸规则）                        21 条都有发射点
OK   04 每条 fixture 见证真的触发                              20 条见证全部触发
OK   05 没有孤儿夹具（磁盘上有、表里没引用）                             18 个夹具全部被引用
OK   06 没有缺失夹具（表里引用了、磁盘上没有）                            18 个引用全部存在
OK   07 没有漏登记 witness 的规则                              全部规则都登记了见证类型
OK   08 mutation 见证只在变异测试里触发，且在 src/ 有发射点              CP006(prover-skips-maxlength)
OK   09 公共 API 面齐全（名单与模块导出双向对齐）                        45 个名字双向对齐（模块实际导出 45 个）
OK   10 规则表与 CLI rules 输出条数一致                          两边都是 21 条

10/10 项对账通过
```

```console
$ node scripts/mutate.mjs 2>&1 | tail -1
11/11 个变异被抓住
```

第五道是 `node examples/demo.mjs`：六个真实形态的判定 + 规则表自检，末段自证「不存在从未触发过的规则」。

```console
$ node examples/demo.mjs 2>&1 | tail -6

规则表自检
  规则 21 条 / 夹具见证 20 条 / 变异见证 1 条
  夹具见证全部真的触发：是
  夹具 18 个，无孤儿、无缺失
  只靠变异触发的规则：CP006(prover-skips-maxlength)
```

第六道 `npm run check:readme` 就是上面这些块本身的校验：每个 `console` 块的输出必须与真实执行逐字节相同，`--write` 用真实输出重写。它**不能在文档里展示自己的输出** —— 那会无限递归（第一版真的这么写了，跑了 132 秒才被杀掉）。它的输出形态是每个块一行 `OK`，末尾一行 `N/N 个 console 块与真实输出一致`，而这个 N 由 `test/docs.test.mjs` 断言，不靠手抄。

## 建模子集

**能推理**（参与包含判定）：`type` `enum` `const` `minimum` `maximum` `exclusiveMinimum/Maximum`（数字形态）`minLength` `maxLength` `minItems` `maxItems` `items` `properties` `required` `additionalProperties` `allOf` `anyOf` `oneOf` `not`（保守）`$ref`（本文件内，非递归）

**只能验证**（参与反例复核，不参与推理）：`pattern` `patternProperties` `multipleOf` `uniqueItems` `propertyNames` `dependentRequired` `dependentSchemas` `if/then/else` `contains` `prefixItems` `minContains` `maxContains` `unevaluatedProperties` `unevaluatedItems`

**忽略**（不影响接受集合）：`title` `description` `default` `examples` `deprecated` `readOnly` `writeOnly` `format` `$comment` `$id` `$schema` `$anchor`

**不判**：递归 `$ref`、draft-04 布尔型区间开关、跨文件 `$ref`（只支持 `#/...`）、`$dynamicRef`。

## 目录结构

```
bin/compatproof.mjs      CLI 入口
src/schema.mjs           归一化 + 空真检测 + 关键字适用类型
src/eval.mjs             严格验证器（每条失败带机器可读 code）
src/contain.mjs          符号包含判定（三值）
src/witness.mjs          反例生成 + 双严格复核
src/verdict.mjs          两个方向 → 结论、归因、退出码
src/rules.mjs            21 条规则 + 见证登记
src/report.mjs           文本 / JSON 渲染
src/cli.mjs              参数解析与错误映射
examples/fixtures/       18 个成对文档（每条规则一个）
examples/schemas/        两份独立 schema（--from/--to 示例）
examples/witnesses.mjs   规则见证注册表
examples/demo.mjs        六场景演示 + 规则表自检
scripts/                 对账 / README 校验 / 变异测试
test/                    7 份测试文件
```

## 已知边界

- **只判本文件内的 `$ref`**。跨文件引用需要解析器 + 网络，与「离线可跑」冲突。
- **`oneOf` 的判定是保守的**：只有当「恰好一条分支被蕴含，且其余分支与 A 的类型集合不相交」时才判成立，否则弃权。更精确的判定需要不相交性证明，不在 v0.1.0 范围内。
- **`not` 一律弃权**（B 侧），因为「A 的实例全部落在 `not` 里」需要否定性推理。
- **数值区间不处理 `multipleOf` 与区间的交叉**（例如 `minimum: 3, multipleOf: 5` 的最小可行值是 5）。
- **反例搜索有上限**（`--sweep-max`，默认 20000）。截断只削弱对推理器的自检，不影响包含证明本身 —— 这一点在报告的备注里会写明。

## 许可

MIT
