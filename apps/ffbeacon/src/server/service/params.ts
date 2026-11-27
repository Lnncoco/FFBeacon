import {
  canonicalParamsJson,
  type ExpandedParams,
  expandParams,
  type ParamsContext,
} from '@ffbeacon/contract';
import { AppError } from '../errors';

/** SHA-256 over the canonical expanded params + `params_contract` (interface.md §5.1). */
export function paramsHashFor(params: ExpandedParams): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(canonicalParamsJson(params));
  return hasher.digest('hex');
}

const FIELDS_HINT =
  'Fix every field listed in details.fields; `ffbeacon schema --command trial` documents the contract.';

/** Expands params or throws the single aggregated `parameter_invalid`. */
export function expandOrThrow(input: unknown, context: ParamsContext = {}): ExpandedParams {
  const expanded = expandParams(input, context);
  if (expanded.ok) {
    return expanded.params;
  }
  throw new AppError(
    'parameter_invalid',
    'One or more parameters are not valid.',
    expanded.hint ?? FIELDS_HINT,
    { fields: expanded.fields },
  );
}
