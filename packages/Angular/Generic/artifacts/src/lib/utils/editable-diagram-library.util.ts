import { IMetadataProvider, IRunViewProvider, Metadata, RunView, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  MJArtifactEntity,
  MJArtifactTypeEntity,
  MJArtifactVersionEntity,
  MJEnvironmentEntityExtended,
} from '@memberjunction/core-entities';
import type { DiagramDocument } from '@memberjunction/diagram-core';

export interface CreateEditableDiagramArtifactOptions {
  Title: string;
  Description?: string;
  Document: DiagramDocument;
  Provider?: IMetadataProvider | null;
  CurrentUser?: UserInfo | null;
  EnvironmentID?: string;
}

export interface CreatedEditableDiagramArtifact {
  ArtifactID: string;
  VersionID: string;
  ArtifactName: string;
}

/**
 * Persists an independent Library Diagram artifact (`MJ: Artifacts` + `MJ: Artifact Versions` v1)
 * carrying `application/vnd.mj.diagram+json` content. Strictly validates both `.Save()` calls
 * and throws on any persistence error so source ERD views remain untouched.
 */
export async function CreateEditableDiagramArtifactInLibrary(
  options: CreateEditableDiagramArtifactOptions,
): Promise<CreatedEditableDiagramArtifact> {
  const provider = options.Provider ?? Metadata.Provider;
  const user = options.CurrentUser ?? provider.CurrentUser;
  if (!user) {
    throw new Error('Authentication required to save an Editable Diagram to Library.');
  }

  const diagramType = await resolveDiagramArtifactType(provider, user);
  if (!diagramType) {
    throw new Error('The "Diagram" artifact type is not configured or enabled in metadata.');
  }

  const cleanTitle = options.Title.trim() || options.Document.Title?.trim() || 'Editable ERD';
  const serialized = JSON.stringify(options.Document, null, 2);

  const artifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
  artifact.Name = cleanTitle;
  artifact.Description =
    options.Description?.trim() ||
    options.Document.Description?.trim() ||
    'Editable ERD diagram saved from MemberJunction.';
  artifact.TypeID = diagramType.ID;
  artifact.UserID = user.ID;
  artifact.EnvironmentID = options.EnvironmentID || MJEnvironmentEntityExtended.DefaultEnvironmentID;
  artifact.Visibility = 'Always';

  const savedArtifact = await artifact.Save();
  if (!savedArtifact) {
    throw new Error(artifact.LatestResult?.CompleteMessage || 'Failed to save Diagram artifact.');
  }

  const version = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
  version.ArtifactID = artifact.ID;
  version.VersionNumber = 1;
  version.Name = cleanTitle;
  version.Description = artifact.Description;
  version.ContentMode = 'Text';
  version.Content = serialized;
  version.MimeType = diagramType.ContentType || 'application/vnd.mj.diagram+json';
  version.UserID = user.ID;

  const savedVersion = await version.Save();
  if (!savedVersion) {
    throw new Error(version.LatestResult?.CompleteMessage || 'Failed to save initial Diagram artifact version.');
  }

  return {
    ArtifactID: artifact.ID,
    VersionID: version.ID,
    ArtifactName: cleanTitle,
  };
}

async function resolveDiagramArtifactType(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<MJArtifactTypeEntity | null> {
  try {
    await ArtifactMetadataEngine.Instance.Config(false, user, provider);
    const cached = ArtifactMetadataEngine.Instance.ArtifactTypes.find(
      (t) => t.IsEnabled && t.Name.trim().toLowerCase() === 'diagram',
    );
    if (cached) return cached;
  } catch {
    // Fall through to direct RunView lookup
  }

  const rv = new RunView(resolveRunViewProvider(provider));
  const res = await rv.RunView<MJArtifactTypeEntity>(
    {
      EntityName: 'MJ: Artifact Types',
      ExtraFilter: `IsEnabled = 1 AND Name IN ('Diagram', 'JSON')`,
      ResultType: 'entity_object',
    },
    user,
  );
  if (!res.Success || !res.Results || res.Results.length === 0) {
    return null;
  }
  return (
    res.Results.find((t) => t.Name.trim().toLowerCase() === 'diagram') ??
    res.Results.find((t) => t.Name.trim().toLowerCase() === 'json') ??
    null
  );
}

function resolveRunViewProvider(provider: IMetadataProvider): IRunViewProvider | null {
  if ('RunView' in provider && typeof (provider as Partial<IRunViewProvider>).RunView === 'function') {
    return provider as IMetadataProvider & IRunViewProvider;
  }
  return null;
}
