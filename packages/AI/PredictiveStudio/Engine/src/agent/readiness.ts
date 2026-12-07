/**
 * @module agent/readiness
 *
 * Preflight check run by the Model Development Agent before any planning or plan presentation: verifies that
 * Predictive Studio file storage is configured and writable and that the Python ML sidecar is ready, so no plan is
 * drafted or presented when a build cannot run.
 */
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

import { MLSidecarProvider } from '../sidecar-provider';
import { PredictiveStudioStorage } from '../storage/ps-storage-provider';
import { StorageProviderArtifactStore } from '../training/storage-provider-artifact-store';
import { MetadataEntityFactory } from '../training/seams';

/** One missing server prerequisite preventing Predictive Studio from training. */
export interface ReadinessGap {
  readonly Setting: 'PS_STORAGE_PROVIDER' | 'STORAGE_LOCAL_ROOT' | 'PREDICTIVE_STUDIO_SIDECAR';
  readonly Message: string;
}

/** Result of {@link PredictiveStudioReadiness.Check}. */
export type ReadinessResult =
  | { readonly Ready: true }
  | { readonly Ready: false; readonly Missing: readonly ReadinessGap[] };

/** Preflight check for Predictive Studio's storage and Python ML sidecar prerequisites. */
export class PredictiveStudioReadiness {
  /** Heading of the setup instructions in the Predictive Studio guide. */
  public static readonly SETUP_GUIDE_HEADING = 'Setting up Predictive Studio';
  /** Relative path and anchor to the setup section in the Predictive Studio guide. */
  public static readonly SETUP_GUIDE_PATH = 'guides/PREDICTIVE_STUDIO_GUIDE.md#setting-up-predictive-studio';

  /**
   * Checks storage writability (`PS_STORAGE_PROVIDER` / `STORAGE_LOCAL_ROOT`) and sidecar readiness
   * (`PREDICTIVE_STUDIO_SIDECAR_URL` / `PREDICTIVE_STUDIO_PYTHON` / bundled `.venv`) without starting the sidecar.
   */
  public static async Check(provider: IMetadataProvider, contextUser: UserInfo): Promise<ReadinessResult> {
    const [storageGap, sidecarGap] = await Promise.all([
      PredictiveStudioReadiness.checkStorage(provider, contextUser),
      PredictiveStudioReadiness.checkSidecar(),
    ]);
    const missing: ReadinessGap[] = [];
    if (storageGap) missing.push(storageGap);
    if (sidecarGap) missing.push(sidecarGap);
    return missing.length === 0 ? { Ready: true } : { Ready: false, Missing: missing };
  }

  /** Formats missing prerequisites into a clear Chat reply naming every missing setting and the setup page heading. */
  public static FormatMessage(missing: readonly ReadinessGap[]): string {
    const lines = missing.map((gap) => `- **${gap.Setting}**: ${gap.Message}`);
    return [
      'Predictive Studio is not ready to plan or build a model yet because required server setup is missing:',
      ...lines,
      `See "${PredictiveStudioReadiness.SETUP_GUIDE_HEADING}" in \`${PredictiveStudioReadiness.SETUP_GUIDE_PATH}\` for setup instructions, then ask again.`,
    ].join('\n');
  }

  private static async checkStorage(provider: IMetadataProvider, contextUser: UserInfo): Promise<ReadinessGap | null> {
    const storage = new PredictiveStudioStorage(provider, contextUser);
    const store = new StorageProviderArtifactStore(new MetadataEntityFactory(provider), storage);
    try {
      await store.AssertWritable();
      return null;
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      return PredictiveStudioReadiness.classifyStorageError(raw);
    }
  }

  private static classifyStorageError(message: string): ReadinessGap {
    const configuredName = process.env[PredictiveStudioStorage.ENV_VAR]?.trim() || PredictiveStudioStorage.DEFAULT_PROVIDER_NAME;
    const isLocalDefault = configuredName.toLowerCase() === PredictiveStudioStorage.DEFAULT_PROVIDER_NAME.toLowerCase();
    const isMissingProviderRow = message.includes('no File Storage Provider named');
    if (isLocalDefault && !isMissingProviderRow) {
      const withSetting = message.includes('STORAGE_LOCAL_ROOT')
        ? message
        : `${message} (check STORAGE_LOCAL_ROOT)`;
      return { Setting: 'STORAGE_LOCAL_ROOT', Message: withSetting };
    }
    return { Setting: 'PS_STORAGE_PROVIDER', Message: message };
  }

  /** The process's shared sidecar (the one training and scoring use), so a managed sidecar already running is probed on `/health`. */
  private static async checkSidecar(): Promise<ReadinessGap | null> {
    const status = await MLSidecarProvider.Instance.GetSidecar().Readiness();
    return status.Ready === false ? { Setting: 'PREDICTIVE_STUDIO_SIDECAR', Message: status.Detail } : null;
  }
}
