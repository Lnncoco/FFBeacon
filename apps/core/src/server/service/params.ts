import {
  canonicalParamsJson,
  type ExpandedParams,
  expandParams,
  type MediaFacts,
  type ParamsContext,
} from '@ffbeacon/contract';
import { AppError } from '../../infra/errors';

/** SHA-256 over the canonical expanded params + `params_contract` (docs/spec.md §4.6). */
export function paramsHashFor(params: ExpandedParams): string {
  const hasher = new Bun.CryptoHasher('sha256');
  hasher.update(canonicalParamsJson(params));
  return hasher.digest('hex');
}

const FIELDS_HINT =
  'Fix every field listed in details.fields; `ffbeacon schema --command trial` documents the contract.';

/**
 * Expands params or throws the single aggregated `parameter_invalid`. The
 * first audio track's bitrate feeds target-size reachability when audio is
 * stream-copied.
 */
export function expandOrThrow(
  input: unknown,
  context: ParamsContext & { facts?: MediaFacts | null } = {},
): ExpandedParams {
  const { facts, ...rest } = context;
  const expanded = expandParams(input, {
    ...rest,
    source_audio_bitrate_kbps: facts?.audio[0]?.bitrate ?? null,
  });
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
