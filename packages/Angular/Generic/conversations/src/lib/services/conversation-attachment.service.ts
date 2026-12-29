import { Injectable } from '@angular/core';
import { RunView, Metadata, UserInfo, IMetadataProvider } from '@memberjunction/core';
import {
  MJConversationDetailAttachmentEntity,
  MJConversationDetailArtifactEntity,
  MJArtifactVersionEntity,
  MJArtifactEntity,
  MJAIModalityEntity,
  MJAIAgentEntity
} from '@memberjunction/core-entities';
import {
  ConversationUtility,
  DEFAULT_INLINE_STORAGE_THRESHOLD_BYTES,
  AttachmentContent,
  AttachmentType
} from '@memberjunction/ai-core-plus';
import type { IAttachmentBlobStore } from '@memberjunction/ai-core-plus';
import { GraphQLAttachmentBlobStore } from './graphql-attachment-blob-store';
import { MessageAttachment } from '../components/message/message-item.component';
import { PendingAttachment } from '@memberjunction/ng-composer';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';

// Attachment tiles open the viewer by ID. Fetch the version body only in the viewer.
type AttachmentLink = Pick<MJConversationDetailArtifactEntity, 'ID' | 'ConversationDetailID' | 'ArtifactVersionID'>;
type AttachmentVersion = Pick<MJArtifactVersionEntity, 'ID' | 'ArtifactID' | 'ContentMode' | 'MimeType' | 'FileName' | 'Name' | 'ContentSizeBytes'>;
type AttachmentParent = Pick<MJArtifactEntity, 'ID' | 'Type'>;

/**
 * Service for managing conversation attachments.
 * Handles loading, saving, and converting attachments between different formats.
 */
@Injectable({
  providedIn: 'root'
})
export class ConversationAttachmentService {
  /**
   * Where attachment bytes go when they are too large to store inline.
   *
   * Held directly rather than read off the shared `ConversationAttachmentService` in
   * `@memberjunction/aiengine`. That package's entry point imports Node's `crypto`
   * (`AIEngine.ts`, for an embedding-cache key), so a runtime import of it from here pulls the
   * whole server AI engine into Explorer's browser bundle and the build fails to resolve `crypto`.
   * The shared service is a server-side consumer of the same seam, not a dependency of this one.
   *
   * The seam's *type* used to be imported from there with `import type`, on the reasoning that an
   * erased import costs nothing. It does at runtime — but the class-registration manifest generator
   * walks **package.json**, so the declared dependency was a live edge regardless, and it later
   * carried `@memberjunction/storage`'s drivers into the browser manifest. Both the contract and
   * the placement policy (`ConversationUtility`) now come from `@memberjunction/ai-core-plus`, and
   * this package does not declare `aiengine` at all.
   */
  private readonly blobStore: IAttachmentBlobStore = new GraphQLAttachmentBlobStore();

  private _provider: IMetadataProvider | null = null;

  constructor() {}

  /**
   * Set the metadata provider this service should use. When unset, falls back to Metadata.Provider.
   */
  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  /**
   * Load all attachments for a list of conversation detail IDs.
   * Returns a map of ConversationDetailID -> MessageAttachment[]
   */
  async LoadAttachmentsForMessages(
    conversationDetailIds: string[],
    contextUser?: UserInfo
  ): Promise<Map<string, MessageAttachment[]>> {
    const result = new Map<string, MessageAttachment[]>();

    if (!conversationDetailIds || conversationDetailIds.length === 0) {
      return result;
    }

    try {
      const provider = this.Provider;
      const rv = RunView.FromMetadataProvider(provider);
      const idList = conversationDetailIds.map(id => `'${id}'`).join(',');

      // Load input artifacts (ConversationDetailArtifact with Direction='Input').
      // Since the backfill migration (V202605271400__Backfill_Attachment_Artifacts)
      // converted all legacy ConversationDetailAttachment rows to artifact pairs,
      // the artifact junction is the single source of truth — no separate attachment
      // query needed.
      const artifactLinksResult = await rv.RunView<AttachmentLink>({
        EntityName: 'MJ: Conversation Detail Artifacts',
        ExtraFilter: `ConversationDetailID IN (${idList}) AND Direction = 'Input'`,
        ResultType: 'simple',
        Fields: ['ID', 'ConversationDetailID', 'ArtifactVersionID']
      }, contextUser);

      if (artifactLinksResult.Success && artifactLinksResult.Results && artifactLinksResult.Results.length > 0) {
        // Several messages can link to one version. Preserve all the links in their original order.
        const versionIds = [...new Set(artifactLinksResult.Results.map(l => NormalizeUUID(l.ArtifactVersionID)).filter(Boolean))].map(id => `'${id}'`).join(',');
        if (!versionIds) return result;
        const versionsResult = await rv.RunView<AttachmentVersion>({
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ID IN (${versionIds})`,
          ResultType: 'simple',
          Fields: ['ID', 'ArtifactID', 'ContentMode', 'MimeType', 'FileName', 'Name', 'ContentSizeBytes']
        }, contextUser);

        if (versionsResult.Success && versionsResult.Results) {
          const versionMap = new Map<string, AttachmentVersion>();
          for (const v of versionsResult.Results) {
            versionMap.set(NormalizeUUID(v.ID), v);
          }

          // The parent view already joins the type name. Use this provider's
          // field projection, including any restrictions on the badge text.
          const artifactIds = Array.from(new Set(versionsResult.Results.map(v => NormalizeUUID(v.ArtifactID)).filter(Boolean)));
          const artifactMap = new Map<string, AttachmentParent>();
          if (artifactIds.length > 0) {
            const artifactIdList = artifactIds.map(id => `'${id}'`).join(',');
            const artifactsResult = await rv.RunView<AttachmentParent>({
              EntityName: 'MJ: Artifacts',
              ExtraFilter: `ID IN (${artifactIdList})`,
              ResultType: 'simple',
              Fields: ['ID', 'Type']
            }, contextUser);
            if (artifactsResult.Success && artifactsResult.Results) {
              for (const a of artifactsResult.Results) {
                artifactMap.set(NormalizeUUID(a.ID), a);
              }
            }
          }

          const requestedIds = new Map(conversationDetailIds.map(id => [NormalizeUUID(id), id]));
          for (const link of artifactLinksResult.Results) {
            const version = versionMap.get(NormalizeUUID(link.ArtifactVersionID));
            if (version) {
              const parentArtifact = artifactMap.get(NormalizeUUID(version.ArtifactID));
              const detailId = requestedIds.get(NormalizeUUID(link.ConversationDetailID));
              if (!detailId) continue;
              if (!result.has(detailId)) {
                result.set(detailId, []);
              }
              result.get(detailId)!.push({
                id: link.ID,
                type: version.ContentMode === 'File' ? this.getMimeAttachmentType(version.MimeType || '') : 'Document',
                mimeType: version.MimeType || 'text/plain',
                fileName: version.FileName || version.Name || 'Artifact',
                sizeBytes: Number(version.ContentSizeBytes) || 0,
                source: 'artifact',
                artifactId: version.ArtifactID || undefined,
                artifactVersionId: version.ID,
                artifactTypeName: parentArtifact?.Type || undefined
              });
            }
          }
        }
      }
    } catch (error) {
      console.error('Error loading attachments:', error);
    }

    return result;
  }

  /** @deprecated Use {@link LoadAttachmentsForMessages}. */
  async loadAttachmentsForMessages(
    conversationDetailIds: string[],
    contextUser?: UserInfo
  ): Promise<Map<string, MessageAttachment[]>> {
    return this.LoadAttachmentsForMessages(conversationDetailIds, contextUser);
  }

  /**
   * Load attachments for a single message
   */
  async LoadAttachmentsForMessage(
    conversationDetailId: string,
    contextUser?: UserInfo
  ): Promise<MessageAttachment[]> {
    const map = await this.LoadAttachmentsForMessages([conversationDetailId], contextUser);
    return map.get(conversationDetailId) || [];
  }

  /** @deprecated Use {@link LoadAttachmentsForMessage}. */
  async loadAttachmentsForMessage(
    conversationDetailId: string,
    contextUser?: UserInfo
  ): Promise<MessageAttachment[]> {
    return this.LoadAttachmentsForMessage(conversationDetailId, contextUser);
  }

  /**
   * Save pending attachments to the database.
   * Returns the saved attachment entities.
   *
   * @param conversationDetailId - ID of the conversation detail to attach to
   * @param pendingAttachments - Array of pending attachments from the mention editor
   * @param contextUser - User context for the operation
   * @param agent - The agent this turn is addressed to, when the caller has resolved one. Only its
   *   `InlineStorageThresholdBytes` is read, and only to make the inline-vs-storage decision match
   *   what the server would decide for the same file. Omitting it falls back to the system default,
   *   which is correct for a turn with no agent — but a caller that HAS an agent and does not pass
   *   it produces the cross-surface drift this shared policy exists to remove.
   */
  async SaveAttachments(
    conversationDetailId: string,
    pendingAttachments: PendingAttachment[],
    contextUser?: UserInfo,
    agent?: MJAIAgentEntity | null
  ): Promise<MJConversationDetailAttachmentEntity[]> {
    const savedAttachments: MJConversationDetailAttachmentEntity[] = [];
    const rejectionMessages: string[] = [];
    const md = this.Provider;

    for (let i = 0; i < pendingAttachments.length; i++) {
      const pending = pendingAttachments[i];

      try {
        const attachment = await md.GetEntityObject<MJConversationDetailAttachmentEntity>(
          'MJ: Conversation Detail Attachments',
          contextUser
        );

        // Determine attachment type from MIME type
        const attachmentType = ConversationUtility.GetAttachmentTypeFromMime(pending.mimeType);

        attachment.ConversationDetailID = conversationDetailId;
        attachment.ModalityID = this.getModalityIdForType(attachmentType);
        attachment.MimeType = pending.mimeType;
        attachment.FileName = pending.fileName;
        attachment.FileSizeBytes = pending.sizeBytes;
        attachment.Width = pending.width ?? null;
        attachment.Height = pending.height ?? null;
        attachment.DurationSeconds = null; // PendingAttachment doesn't have duration
        attachment.DisplayOrder = i;
        attachment.ThumbnailBase64 = pending.thumbnailUrl ?? null;

        // For artifact references, create a ConversationDetailArtifact with Direction='Input'
        // instead of a ConversationDetailAttachment
        if (pending.source === 'artifact' && pending.artifactVersionId) {
          const artifactLink = await md.GetEntityObject<MJConversationDetailArtifactEntity>(
            'MJ: Conversation Detail Artifacts',
            contextUser
          );
          artifactLink.ConversationDetailID = conversationDetailId;
          artifactLink.ArtifactVersionID = pending.artifactVersionId;
          artifactLink.Direction = 'Input';
          const artifactSaved = await artifactLink.Save();
          if (!artifactSaved) {
            console.error('Failed to save artifact input link:', artifactLink.LatestResult);
          }
          continue; // Skip creating a ConversationDetailAttachment for artifacts
        }

        // Storage placement is NOT this service's decision. `ConversationUtility.ShouldStoreInline`
        // owns it — honouring an agent's `InlineStorageThresholdBytes` before the system default —
        // and it is the same call the server and the mobile app make. This service previously set
        // `InlineData` unconditionally, so a large image went into a database column instead of
        // MJStorage, contradicting the entity's own contract that the two are mutually exclusive
        // and sized.
        if (pending.dataUrl) {
          const base64Data = this.extractBase64FromDataUrl(pending.dataUrl);
          const storeInline = ConversationUtility.ShouldStoreInline(
            pending.sizeBytes,
            agent?.InlineStorageThresholdBytes ?? null,
            DEFAULT_INLINE_STORAGE_THRESHOLD_BYTES,
          );

          if (storeInline) {
            attachment.InlineData = base64Data;
          } else {
            const stored = await this.blobStore.Upload(
              { FileName: pending.fileName, MimeType: pending.mimeType, Base64Data: base64Data },
              contextUser ?? md.CurrentUser,
              md,
            );
            if (!stored?.Success || !stored.FileID) {
              rejectionMessages.push(
                `Attachment "${pending.fileName}" is too large to store inline and could not be uploaded: ${stored?.Error ?? 'storage is not available.'}`,
              );
              continue;
            }
            attachment.FileID = stored.FileID;
          }
        }

        const saved = await attachment.Save();
        if (saved) {
          savedAttachments.push(attachment);
        } else {
          const message = attachment.LatestResult?.CompleteMessage
            ?? `Attachment "${pending.fileName}" was rejected by the server.`;
          console.error('Failed to save attachment:', attachment.LatestResult);
          rejectionMessages.push(message);
        }
      } catch (error) {
        console.error('Error saving attachment:', error);
        rejectionMessages.push(
          `Attachment "${pending.fileName}" failed to upload: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Surface server-side rejections (e.g. unregistered MIME types) to the
    // caller — throwing here lets the message-input toast pipeline display
    // the actual server message rather than silently dropping the file.
    if (rejectionMessages.length > 0) {
      throw new Error(rejectionMessages.join('\n'));
    }

    return savedAttachments;
  }

  /** @deprecated Use {@link SaveAttachments}. */
  async saveAttachments(
    conversationDetailId: string,
    pendingAttachments: PendingAttachment[],
    contextUser?: UserInfo,
    agent?: MJAIAgentEntity | null
  ): Promise<MJConversationDetailAttachmentEntity[]> {
    return this.SaveAttachments(conversationDetailId, pendingAttachments, contextUser, agent);
  }

  /**
   * Create attachment reference tokens for message text.
   * These tokens are stored in the Message field to reference attachments.
   */
  CreateAttachmentReferences(attachments: MJConversationDetailAttachmentEntity[]): string {
    return attachments
      .map(att => {
        const content: AttachmentContent = {
          _mode: 'attachment',
          id: att.ID,
          type: this.getAttachmentTypeFromModality(att.ModalityID),
          mimeType: att.MimeType,
          fileName: att.FileName ?? undefined,
          sizeBytes: att.FileSizeBytes,
          width: att.Width ?? undefined,
          height: att.Height ?? undefined,
          durationSeconds: att.DurationSeconds ?? undefined,
          thumbnailBase64: att.ThumbnailBase64 ?? undefined
        };
        return ConversationUtility.CreateAttachmentReference(content);
      })
      .join(' ');
  }

  /** @deprecated Use {@link CreateAttachmentReferences}. */
  createAttachmentReferences(attachments: MJConversationDetailAttachmentEntity[]): string {
    return this.CreateAttachmentReferences(attachments);
  }

  /**
   * Convert a database entity to a MessageAttachment for display
   */
  private convertToMessageAttachment(entity: MJConversationDetailAttachmentEntity): MessageAttachment {
    // Determine content URL
    let contentUrl: string | undefined;
    let thumbnailUrl: string | undefined;

    if (entity.InlineData) {
      // Create data URL from inline data
      contentUrl = `data:${entity.MimeType};base64,${entity.InlineData}`;
    } else if (entity.FileID) {
      // TODO: Integrate with MJStorage to get pre-authenticated URL
      contentUrl = undefined; // Will need to be loaded separately
    }

    // Use thumbnail if available
    if (entity.ThumbnailBase64) {
      thumbnailUrl = entity.ThumbnailBase64.startsWith('data:')
        ? entity.ThumbnailBase64
        : `data:image/jpeg;base64,${entity.ThumbnailBase64}`;
    }

    return {
      id: entity.ID,
      type: this.getAttachmentTypeFromModality(entity.ModalityID),
      mimeType: entity.MimeType,
      fileName: entity.FileName,
      sizeBytes: entity.FileSizeBytes,
      width: entity.Width ?? undefined,
      height: entity.Height ?? undefined,
      thumbnailUrl: thumbnailUrl,
      contentUrl: contentUrl
    };
  }

  /**
   * Get the AttachmentType from a modality ID
   */
  private getAttachmentTypeFromModality(modalityId: string): AttachmentType {
    const modality = AIEngineBase.Instance.Modalities.find(m => UUIDsEqual(m.ID, modalityId))

    const name = modality?.Name?.toLowerCase() || '';

    if (name === 'image') return 'Image';
    if (name === 'video') return 'Video';
    if (name === 'audio') return 'Audio';

    return 'Document';
  }

  /**
   * Get the AttachmentType from a MIME type string
   */
  private getMimeAttachmentType(mimeType: string): 'Image' | 'Video' | 'Audio' | 'Document' {
    if (mimeType.startsWith('image/')) return 'Image';
    if (mimeType.startsWith('video/')) return 'Video';
    if (mimeType.startsWith('audio/')) return 'Audio';
    return 'Document';
  }

  /**
   * Get the modality ID for an attachment type
   */
  private getModalityIdForType(type: AttachmentType): string {
    // Map AttachmentType to modality name
    // AttachmentType is 'Image' | 'Video' | 'Audio' | 'Document'
    // Modality names are 'Image', 'Audio', 'Video', 'File'
    let modalityName = type.toLowerCase().trim();
    if (modalityName === 'document') {
      modalityName = 'file';
    }

    const modality = AIEngineBase.Instance.Modalities.find(m => m.Name?.trim().toLowerCase() === modalityName);
    if (modality) {
      return modality.ID;
    }

    // Fallback to 'file' modality if specific type not found
    // recursive call, so long as the current modality isn't file as that
    // would cause infinite recursion/stack overflow
    if (modalityName !== 'file') {
      return this.getModalityIdForType('Document');
    }
    else {
      return '';
    }
  }
 
  /**
   * Extract base64 data from a data URL
   */
  private extractBase64FromDataUrl(dataUrl: string): string {
    const matches = dataUrl.match(/^data:[^;]+;base64,(.+)$/);
    return matches ? matches[1] : dataUrl;
  }

  /**
   * Create a thumbnail from an image file.
   * Returns a base64 data URL of the thumbnail.
   */
  async CreateThumbnail(
    file: File,
    maxSize: number = 200
  ): Promise<string | null> {
    return new Promise((resolve) => {
      if (!file.type.startsWith('image/')) {
        resolve(null);
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;

          // Scale down to maxSize
          if (width > height) {
            if (width > maxSize) {
              height = Math.round((height * maxSize) / width);
              width = maxSize;
            }
          } else {
            if (height > maxSize) {
              width = Math.round((width * maxSize) / height);
              height = maxSize;
            }
          }

          canvas.width = width;
          canvas.height = height;

          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', 0.7));
          } else {
            resolve(null);
          }
        };
        img.onerror = () => resolve(null);
        img.src = e.target?.result as string;
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  /** @deprecated Use {@link CreateThumbnail}. */
  async createThumbnail(
    file: File,
    maxSize: number = 200
  ): Promise<string | null> {
    return this.CreateThumbnail(file, maxSize);
  }

  /**
   * Get image dimensions from a file
   */
  async GetImageDimensions(file: File): Promise<{ width: number; height: number } | null> {
    return new Promise((resolve) => {
      if (!file.type.startsWith('image/')) {
        resolve(null);
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          resolve({ width: img.width, height: img.height });
        };
        img.onerror = () => resolve(null);
        img.src = e.target?.result as string;
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
    });
  }

  /** @deprecated Use {@link GetImageDimensions}. */
  async getImageDimensions(file: File): Promise<{ width: number; height: number } | null> {
    return this.GetImageDimensions(file);
  }

  /**
   * Process a file and create a PendingAttachment.
   * This creates the data structure needed for the mention editor component.
   */
  async ProcessFile(file: File): Promise<PendingAttachment> {
    // Read file data URL
    const dataUrl = await this.fileToDataUrl(file);

    const pending: PendingAttachment = {
      id: this.generateTempId(),
      file: file,
      dataUrl: dataUrl,
      mimeType: file.type,
      fileName: file.name,
      sizeBytes: file.size
    };

    // Get image dimensions and create thumbnail
    const type = ConversationUtility.GetAttachmentTypeFromMime(file.type);
    if (type === 'Image') {
      const dimensions = await this.GetImageDimensions(file);
      if (dimensions) {
        pending.width = dimensions.width;
        pending.height = dimensions.height;
      }

      const thumbnail = await this.CreateThumbnail(file);
      if (thumbnail) {
        pending.thumbnailUrl = thumbnail;
      }
    }

    return pending;
  }

  /** @deprecated Use {@link ProcessFile}. */
  async processFile(file: File): Promise<PendingAttachment> {
    return this.ProcessFile(file);
  }

  /**
   * Convert a file to a data URL
   */
  private fileToDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  /**
   * Generate a temporary ID for pending attachments
   */
  private generateTempId(): string {
    return `temp-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }
}
