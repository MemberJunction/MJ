import { randomBytes } from 'node:crypto';
import { SetDeltaTokenSecret } from '@memberjunction/lists';

/** 32 random bytes (256-bit HMAC-SHA256 signing key) for single-instance non-production boots. */
const EPHEMERAL_DELTA_SECRET_BYTES = 32;

export interface ListDeltaSecretConfigResult {
  Configured: boolean;
  Ephemeral: boolean;
}

/**
 * Configures the HMAC signing secret for Lists preview/compose delta tokens (`MJ_LIST_DELTA_SECRET`).
 *
 * - When `MJ_LIST_DELTA_SECRET` is set, uses it directly.
 * - In non-production (`NODE_ENV !== 'production'`), generates a cryptographically random
 *   per-process ephemeral secret so single-instance dev and CI servers support `ComposeLists`,
 *   `PreviewListDelta`, `PreviewListRefresh`, and `ApplyListDelta` out of the box.
 * - In production (`NODE_ENV === 'production'`), leaves the secret unset (fail-closed) and logs
 *   a startup warning so multi-instance deployments cannot mint cross-instance-invalid tokens.
 */
export function ConfigureListDeltaSecret(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = console.warn,
): ListDeltaSecretConfigResult {
  const configured = env.MJ_LIST_DELTA_SECRET?.trim();
  if (configured) {
    SetDeltaTokenSecret(configured);
    return { Configured: true, Ephemeral: false };
  }

  const isProduction = env.NODE_ENV?.trim().toLowerCase() === 'production';
  if (isProduction) {
    SetDeltaTokenSecret(undefined);
    warn(
      '[Lists] MJ_LIST_DELTA_SECRET is not set in production; list delta previews and set-operation commits will fail closed until MJ_LIST_DELTA_SECRET is configured.',
    );
    return { Configured: false, Ephemeral: false };
  }

  const ephemeral = randomBytes(EPHEMERAL_DELTA_SECRET_BYTES).toString('hex');
  SetDeltaTokenSecret(ephemeral);
  warn(
    '[Lists] MJ_LIST_DELTA_SECRET is not set; using an ephemeral per-process secret in non-production mode (single-instance dev/CI only). Configure MJ_LIST_DELTA_SECRET in production.',
  );
  return { Configured: true, Ephemeral: true };
}
