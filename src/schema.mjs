// 把一份 JSON Schema 归一成「只含可判定关键字」的节点。
//
// 一条贯穿全项目的原则：**归一化只会丢掉约束，不会凭空增加约束**。
// 丢掉 A 侧的约束会让 A 变大，于是 `A ⊆ B` 更难成立 —— 这是保守方向；
// 丢掉 B 侧的约束会让 B 变大，`A ⊆ B` 更容易成立 —— 这是**危险方向**。
// 所以：A 侧遇到不认识的关键字可以安静忽略，B 侧遇到必须登记为弃权。
// 反例的复核交给严格验证器（eval.mjs），它比推理器强，能验 pattern 这类
// 「能判定实例、不能判定包含」的关键字。

export class SchemaError extends Error {
  constructor(message, where) {
    super(message);
    this.name = 'SchemaError';
    this.where = where ?? null;
  }
}

export const TYPES = ['null', 'boolean', 'object', 'array', 'number', 'string', 'integer'];

// 参与包含推理的关键字。
export const DECIDED = [
  'type', 'enum', 'const',
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum',
  'minLength', 'maxLength',
  'minItems', 'maxItems', 'items',
  'properties', 'required', 'additionalProperties',
  'allOf', 'anyOf', 'oneOf', 'not',
];

// 只能验实例、不能推理包含的关键字：出现在 B 侧就弃权，出现在 A 侧只是让 A 变小。
export const VALIDATE_ONLY = [
  'pattern', 'patternProperties', 'multipleOf', 'uniqueItems',
  'propertyNames', 'dependentRequired', 'dependentSchemas',
  'if', 'then', 'else', 'contains', 'prefixItems', 'unevaluatedProperties',
  'unevaluatedItems', 'minContains', 'maxContains', '$dynamicRef', '$dynamicAnchor',
];

// 纯注解，按 JSON Schema 2020-12 不参与断言。
export const ANNOTATIONS = [
  'title', 'description', 'default', 'examples', 'deprecated',
  'readOnly', 'writeOnly', '$comment', '$id', '$schema', '$anchor', 'format',
];

const KEYWORD_APPLIES = {
  minimum: ['number', 'integer'],
  maximum: ['number', 'integer'],
  exclusiveMinimum: ['number', 'integer'],
  exclusiveMaximum: ['number', 'integer'],
  minLength: ['string'],
  maxLength: ['string'],
  minItems: ['array'],
  maxItems: ['array'],
  items: ['array'],
  prefixItems: ['array'],
  properties: ['object'],
  required: ['object'],
  additionalProperties: ['object'],
  patternProperties: ['object'],
  propertyNames: ['object'],
  dependentRequired: ['object'],
  dependentSchemas: ['object'],
  pattern: ['string'],
  multipleOf: ['number', 'integer'],
  uniqueItems: ['array'],
  contains: ['array'],
};

// 关键字的「适用类型」：不适用于某类型时，该关键字对该类型的实例是空真的。
export function appliesTo(keyword, types) {
  const need = KEYWORD_APPLIES[keyword];
  if (!need) return true;
  if (types === null) return true;
  return types.some((t) => need.includes(t));
}

export function typesOf(node) {
  return node.types;
}

export function typeLabel(types) {
  if (types === null) return '任意类型';
  return types.join('|');
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function asSchemaList(raw, where, root, stack) {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((s, i) => normalizeNode(s, `${where}[${i}]`, root, stack));
}

function resolveRef(ref, root, stack) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    throw new SchemaError(`只支持本文件内的 $ref（#/...），收到 ${JSON.stringify(ref)}`, '$ref');
  }
  if (stack.includes(ref)) return { recursive: true, node: null };
  const parts = ref.slice(2).split('/').map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur = root;
  for (const p of parts) {
    if (!isPlainObject(cur) || !(p in cur)) {
      throw new SchemaError(`$ref 指向不存在的路径 ${ref}`, '$ref');
    }
    cur = cur[p];
  }
  return { recursive: false, node: normalizeNode(cur, ref, root, [...stack, ref]) };
}

// 归一化节点的统一形状。
//
// 三种「特殊 kind」（true / false / recursive）也走这个工厂，**不是**为了好看：
// 一旦它们的字段集合和普通 schema 不一样，下游任何一处 `b.required` / `b.additionalProperties`
// 就会在「某一侧是 true」时抛 TypeError。这个坑踩过一次（open-side 用例），
// 与其在每个调用点补 kind 判断，不如让所有节点同构 —— 同构就不会漏。
export function blankNode(where = '<合成>', raw = {}) {
  return {
    kind: 'schema',
    where,
    raw,
    ref: null,
    extra: {},
    unvalidatable: [],
    types: null,
    enumValues: null,
    constValue: undefined,
    hasConst: false,
    minimum: undefined,
    maximum: undefined,
    exclusiveMinimum: false,
    exclusiveMaximum: false,
    minLength: undefined,
    maxLength: undefined,
    minItems: undefined,
    maxItems: undefined,
    items: null,
    properties: {},
    required: [],
    additionalProperties: true,
    allOf: [],
    anyOf: [],
    oneOf: [],
    not: null,
    ignored: [],   // A 侧可以安静忽略的关键字
    blocking: [],  // B 侧会阻塞推理的关键字
    notes: [],
  };
}

// 布尔 schema：true 接受一切，false 拒绝一切。
function normalizeNode(raw, where, root, stack) {
  if (raw === true) return { ...blankNode(where, raw), kind: 'true' };
  if (raw === false) return { ...blankNode(where, raw), kind: 'false' };
  if (!isPlainObject(raw)) {
    throw new SchemaError(`schema 必须是对象或布尔值，收到 ${JSON.stringify(raw)}`, where);
  }

  const node = blankNode(where, raw);

  // $ref 与同层关键字合并：2020-12 允许兄弟关键字，draft-07 会忽略它们。
  if (raw.$ref !== undefined) {
    const { recursive, node: target } = resolveRef(raw.$ref, root, stack);
    if (recursive) {
      return { ...blankNode(where, raw), kind: 'recursive', ref: raw.$ref };
    }
    const merged = { ...target };
    // 兄弟关键字以 allOf 的形式叠加，保持「两者都要满足」。
    const siblings = Object.keys(raw).filter((k) => k !== '$ref');
    if (siblings.length > 0) {
      const rest = {};
      for (const k of siblings) rest[k] = raw[k];
      const restNode = normalizeNode(rest, `${where}($ref 兄弟)`, root, stack);
      merged.allOf = [...(merged.allOf ?? []), restNode];
    }
    return merged;
  }

  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case 'type': {
        const list = Array.isArray(value) ? value : [value];
        for (const t of list) {
          if (!TYPES.includes(t)) throw new SchemaError(`未知 type ${JSON.stringify(t)}`, `${where}/type`);
        }
        node.types = [...new Set(list)];
        break;
      }
      case 'nullable': {
        // OpenAPI 3.0 扩展：nullable: true 等价于类型里加 null。
        if (value === true) {
          const base = node.types ?? TYPES.filter((t) => t !== 'null');
          node.types = [...new Set([...base, 'null'])];
          node.notes.push('nullable: true 已展开为类型并集含 null');
        }
        break;
      }
      case 'enum': {
        if (!Array.isArray(value)) throw new SchemaError('enum 必须是数组', `${where}/enum`);
        node.enumValues = value.slice();
        break;
      }
      case 'const': {
        node.hasConst = true;
        node.constValue = value;
        break;
      }
      case 'minimum': node.minimum = num(value, `${where}/minimum`); break;
      case 'maximum': node.maximum = num(value, `${where}/maximum`); break;
      case 'exclusiveMinimum': {
        if (typeof value === 'boolean') {
          node.blocking.push({ keyword: 'exclusiveMinimum(布尔形态)', where: `${where}/exclusiveMinimum` });
          node.notes.push('draft-04 的布尔型 exclusiveMinimum 不在判定范围内');
        } else {
          node.exclusiveMinimum = true;
          node.minimum = num(value, `${where}/exclusiveMinimum`);
        }
        break;
      }
      case 'exclusiveMaximum': {
        if (typeof value === 'boolean') {
          node.blocking.push({ keyword: 'exclusiveMaximum(布尔形态)', where: `${where}/exclusiveMaximum` });
        } else {
          node.exclusiveMaximum = true;
          node.maximum = num(value, `${where}/exclusiveMaximum`);
        }
        break;
      }
      case 'minLength': node.minLength = int(value, `${where}/minLength`); break;
      case 'maxLength': node.maxLength = int(value, `${where}/maxLength`); break;
      case 'minItems': node.minItems = int(value, `${where}/minItems`); break;
      case 'maxItems': node.maxItems = int(value, `${where}/maxItems`); break;
      case 'items': {
        if (Array.isArray(value)) {
          node.blocking.push({ keyword: 'items(数组形态)', where: `${where}/items` });
        } else {
          node.items = normalizeNode(value, `${where}/items`, root, stack);
        }
        break;
      }
      case 'properties': {
        if (!isPlainObject(value)) throw new SchemaError('properties 必须是对象', `${where}/properties`);
        for (const [name, sub] of Object.entries(value)) {
          node.properties[name] = normalizeNode(sub, `${where}/properties/${name}`, root, stack);
        }
        break;
      }
      case 'required': {
        if (!Array.isArray(value)) throw new SchemaError('required 必须是数组', `${where}/required`);
        for (const name of value) {
          if (typeof name !== 'string') throw new SchemaError('required 的元素必须是字符串', `${where}/required`);
        }
        node.required = [...new Set(value)];
        break;
      }
      case 'additionalProperties': {
        node.additionalProperties = value === true ? true : value === false ? false : normalizeNode(value, `${where}/additionalProperties`, root, stack);
        break;
      }
      case 'allOf': node.allOf = asSchemaList(value, `${where}/allOf`, root, stack); break;
      case 'anyOf': node.anyOf = asSchemaList(value, `${where}/anyOf`, root, stack); break;
      case 'oneOf': node.oneOf = asSchemaList(value, `${where}/oneOf`, root, stack); break;
      case 'not': node.not = normalizeNode(value, `${where}/not`, root, stack); break;
      case 'patternProperties': {
        if (!isPlainObject(value)) throw new SchemaError('patternProperties 必须是对象', `${where}/patternProperties`);
        node.extra.patternProperties = [];
        for (const [re, sub] of Object.entries(value)) {
          node.extra.patternProperties.push([re, normalizeNode(sub, `${where}/patternProperties/${re}`, root, stack)]);
        }
        node.ignored.push({ keyword: 'patternProperties', where: `${where}/patternProperties` });
        node.blocking.push({ keyword: 'patternProperties', where: `${where}/patternProperties` });
        break;
      }
      case 'propertyNames': {
        node.extra.propertyNames = normalizeNode(value, `${where}/propertyNames`, root, stack);
        node.ignored.push({ keyword: 'propertyNames', where: `${where}/propertyNames` });
        node.blocking.push({ keyword: 'propertyNames', where: `${where}/propertyNames` });
        break;
      }
      case 'dependentRequired': {
        node.extra.dependentRequired = value;
        node.ignored.push({ keyword: 'dependentRequired', where: `${where}/dependentRequired` });
        node.blocking.push({ keyword: 'dependentRequired', where: `${where}/dependentRequired` });
        break;
      }
      case 'dependentSchemas': {
        if (!isPlainObject(value)) throw new SchemaError('dependentSchemas 必须是对象', `${where}/dependentSchemas`);
        node.extra.dependentSchemas = {};
        for (const [name, sub] of Object.entries(value)) {
          node.extra.dependentSchemas[name] = normalizeNode(sub, `${where}/dependentSchemas/${name}`, root, stack);
        }
        node.ignored.push({ keyword: 'dependentSchemas', where: `${where}/dependentSchemas` });
        node.blocking.push({ keyword: 'dependentSchemas', where: `${where}/dependentSchemas` });
        break;
      }
      case 'if': node.extra.if = normalizeNode(value, `${where}/if`, root, stack); break;
      case 'then': {
        node.extra.then = normalizeNode(value, `${where}/then`, root, stack);
        node.ignored.push({ keyword: 'then', where: `${where}/then` });
        node.blocking.push({ keyword: 'then', where: `${where}/then` });
        break;
      }
      case 'else': {
        node.extra.else = normalizeNode(value, `${where}/else`, root, stack);
        node.ignored.push({ keyword: 'else', where: `${where}/else` });
        node.blocking.push({ keyword: 'else', where: `${where}/else` });
        break;
      }
      case 'contains': {
        node.extra.contains = normalizeNode(value, `${where}/contains`, root, stack);
        node.ignored.push({ keyword: 'contains', where: `${where}/contains` });
        node.blocking.push({ keyword: 'contains', where: `${where}/contains` });
        break;
      }
      case 'prefixItems': {
        node.extra.prefixItems = asSchemaList(value, `${where}/prefixItems`, root, stack);
        node.ignored.push({ keyword: 'prefixItems', where: `${where}/prefixItems` });
        node.blocking.push({ keyword: 'prefixItems', where: `${where}/prefixItems` });
        break;
      }
      case 'unevaluatedProperties':
      case 'unevaluatedItems': {
        // 这三个登记必须同时做，缺一个就会偏：
        // unvalidatable → 验证器说「我验不了这个」，strict 置 false；
        // ignored      → A 侧可以安静忽略（A 变小，不影响 A ⊆ B）；
        // blocking     → B 侧必须弃权（B 变大，会让 A ⊆ B 假成立）。
        node.unvalidatable.push(key);
        node.ignored.push({ keyword: key, where: `${where}/${key}` });
        node.blocking.push({ keyword: key, where: `${where}/${key}` });
        break;
      }
      case '$defs':
      case 'definitions':
        break; // 只在被 $ref 引用时才展开
      default: {
        if (VALIDATE_ONLY.includes(key)) {
          node.ignored.push({ keyword: key, where: `${where}/${key}` });
          node.blocking.push({ keyword: key, where: `${where}/${key}` });
        } else if (!ANNOTATIONS.includes(key)) {
          node.ignored.push({ keyword: key, where: `${where}/${key}` });
          node.blocking.push({ keyword: key, where: `${where}/${key}` });
        }
        break;
      }
    }
  }

  return node;
}

function num(value, where) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SchemaError(`需要一个有限数字，收到 ${JSON.stringify(value)}`, where);
  }
  return value;
}

function int(value, where) {
  if (!Number.isInteger(value) || value < 0) {
    throw new SchemaError(`需要一个非负整数，收到 ${JSON.stringify(value)}`, where);
  }
  return value;
}

// 收集整棵树里的 blocking / ignored / recursive，供判定层决定弃权范围。
export function collect(node, acc = { blocking: [], ignored: [], recursive: [] }, seen = new Set()) {
  if (!node || seen.has(node)) return acc;
  seen.add(node);
  if (node.kind === 'recursive') {
    acc.recursive.push({ ref: node.ref, where: node.where });
    return acc;
  }
  if (node.kind !== 'schema') return acc;
  for (const b of node.blocking) acc.blocking.push(b);
  for (const i of node.ignored) acc.ignored.push(i);
  for (const sub of Object.values(node.properties)) collect(sub, acc, seen);
  if (node.additionalProperties && typeof node.additionalProperties === 'object') collect(node.additionalProperties, acc, seen);
  if (node.items) collect(node.items, acc, seen);
  for (const sub of node.allOf) collect(sub, acc, seen);
  for (const sub of node.anyOf) collect(sub, acc, seen);
  for (const sub of node.oneOf) collect(sub, acc, seen);
  if (node.not) collect(node.not, acc, seen);
  return acc;
}

// 判定一个节点是否「接受不到任何实例」。空真的包含关系不能算兼容。
export function isSatisfiable(node) {
  if (node.kind === 'false') return { ok: false, reason: '布尔 schema false 拒绝一切实例' };
  if (node.kind === 'recursive') return { ok: true, reason: null };
  if (node.kind === 'true') return { ok: true, reason: null };

  if (node.types !== null && node.types.length === 0) {
    return { ok: false, reason: 'type 为空数组' };
  }
  if (node.enumValues !== null && node.enumValues.length === 0) {
    return { ok: false, reason: 'enum 为空数组' };
  }
  if (node.hasConst && node.enumValues !== null && !node.enumValues.some((v) => deepEqual(v, node.constValue))) {
    return { ok: false, reason: 'const 不在 enum 里' };
  }
  // 值是否落在声明的类型里。注意 integer 落在 number 里是合法的 ——
  // 直接拿 jsonTypeOf(v) 去 includes 会把 `{type:'number', const:1}` 误判成不可满足。
  const typeFits = (types, v) => {
    const t = jsonTypeOf(v);
    return types.includes(t) || (t === 'integer' && types.includes('number'));
  };
  if (node.hasConst && node.types !== null && !typeFits(node.types, node.constValue)) {
    return { ok: false, reason: `const 的类型 ${jsonTypeOf(node.constValue)} 不在 type ${node.types.join('|')} 里` };
  }
  if (node.enumValues !== null && node.types !== null) {
    const survivors = node.enumValues.filter((v) => typeFits(node.types, v));
    if (survivors.length === 0) {
      return { ok: false, reason: `enum 里没有一个值属于 type ${node.types.join('|')}` };
    }
  }
  if (node.minimum !== undefined && node.maximum !== undefined) {
    if (node.exclusiveMinimum && node.exclusiveMaximum ? node.minimum >= node.maximum : node.minimum > node.maximum) {
      return { ok: false, reason: '下界大于上界' };
    }
  }
  if (node.minLength !== undefined && node.maxLength !== undefined && node.minLength > node.maxLength) {
    return { ok: false, reason: 'minLength 大于 maxLength' };
  }
  if (node.minItems !== undefined && node.maxItems !== undefined && node.minItems > node.maxItems) {
    return { ok: false, reason: 'minItems 大于 maxItems' };
  }

  // required 里有 properties 没声明、且 additionalProperties 为 false 的字段：
  // 这个对象既要出现该字段，又不允许出现该字段。
  if (node.additionalProperties === false) {
    const undeclared = node.required.filter((name) => !(name in node.properties));
    if (undeclared.length > 0) {
      return { ok: false, reason: `required 要求 ${undeclared.join(',')} 出现，但 additionalProperties: false 又禁止它出现` };
    }
  }

  // `not` 只判两个能判死的边界：not true 拒绝一切、not false 什么也不排除。
  // 其余情况不猜 —— 「不知道是否可满足」不等于「不可满足」，
  // 而且 implies() 遇到 A 侧有 not 一律弃权，所以这里放宽不会变成假绿灯。
  if (node.not && node.not.kind === 'true') {
    return { ok: false, reason: 'not: true 排除一切实例' };
  }

  for (const sub of node.allOf) {
    const st = isSatisfiable(sub);
    if (!st.ok) return { ok: false, reason: `allOf 分支不可满足：${st.reason}` };
  }

  // allOf 的类型交集为空。
  if (node.allOf.length > 0) {
    let acc = node.types;
    for (const sub of node.allOf) {
      const subTypes = sub.kind === 'schema' ? sub.types : sub.kind === 'false' ? [] : null;
      if (subTypes === null) continue;
      if (acc === null) acc = subTypes;
      else acc = acc.filter((t) => subTypes.includes(t) || (t === 'integer' && subTypes.includes('number')));
      if (acc.length === 0) return { ok: false, reason: 'allOf 各分支的 type 交集为空' };
    }
  }

  return { ok: true, reason: null };
}

export function jsonTypeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  return ka.every((k, i) => k === kb[i] && deepEqual(a[k], b[k]));
}

export function normalize(raw, { name = 'schema' } = {}) {
  if (raw === undefined) throw new SchemaError('schema 为空', name);
  const node = normalizeNode(raw, name, raw, []);
  const acc = collect(node);
  return { node, ...acc };
}
