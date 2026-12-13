export { VERSION } from './version.mjs';

export {
  normalize,
  blankNode,
  isSatisfiable,
  collect,
  appliesTo,
  jsonTypeOf,
  deepEqual,
  SchemaError,
  TYPES,
  DECIDED,
  VALIDATE_ONLY,
  ANNOTATIONS,
} from './schema.mjs';

export { validate, accepts, strictlyAccepts } from './eval.mjs';

export {
  contains,
  implies,
  conjunction,
  effTypes,
  typeSubset,
  propsOf,
  requiredOf,
} from './contain.mjs';

export {
  propose,
  sweep,
  poolFor,
  sampleFor,
  violateFor,
  verifyWitness,
  bestWitness,
} from './witness.mjs';

export { compare, VERDICTS, CLASSES, EXIT } from './verdict.mjs';

export { RULES, SEVERITIES, rule, finding } from './rules.mjs';

export { renderText, renderJson } from './report.mjs';

export { run, main, loadPair, pairFromDocument, UsageError } from './cli.mjs';
