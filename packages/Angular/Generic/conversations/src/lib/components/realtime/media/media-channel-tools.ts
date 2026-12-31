import { RealtimeToolDefinition } from '@memberjunction/ai';

/**
 * The shared name prefix of every Media-channel tool — the key the session registers so all
 * `Media_*` tool calls route locally to {@link RealtimeMediaChannel.ApplyAgentTool} (executed in
 * the browser, mutating the channel's {@link MediaChannelState}) instead of the generic server
 * tool relay. Mirrors `Whiteboard_` / `browser_`.
 */
export const MEDIA_TOOL_PREFIX = 'Media_';

/** The canonical Media tool names (one per `Media_*` capability). */
export const MEDIA_TOOL_NAMES = {
  ShowMedia: 'Media_ShowMedia',
  CloseMedia: 'Media_CloseMedia',
  PlayMedia: 'Media_PlayMedia',
  Highlight: 'Media_Highlight',
  ClearAll: 'Media_ClearAll',
} as const;

/**
 * The Media channel's CLIENT-EXECUTED tool declarations — registered with the realtime model at
 * session mint and routed back to {@link RealtimeMediaChannel.ApplyAgentTool} by the `Media_`
 * prefix. They let the agent put visuals (images, video, audio, PDFs, web pages) on the shared
 * Media surface during the call, switch between them, highlight a region, and clear the board.
 */
export const MEDIA_TOOL_DEFINITIONS: RealtimeToolDefinition[] = [
  {
    Name: MEDIA_TOOL_NAMES.ShowMedia,
    Description:
      'Show media (image/video/audio/PDF/web) in a new active Media tab. Pass `url` OR `fileId`; returns item id.',
    ParametersSchema: {
      type: 'object',
      properties: {
        mediaType: {
          type: 'string',
          enum: ['image', 'video', 'audio', 'pdf', 'web'],
          description: 'Media kind.',
        },
        url: {
          type: 'string',
          description: 'Absolute public URL (or pass `fileId`).',
        },
        fileId: {
          type: 'string',
          description: '"MJ: Files" ID (or pass `url`).',
        },
        displayName: {
          type: 'string',
          description: 'Short tab label.',
        },
        caption: {
          type: 'string',
          description: 'Optional caption.',
        },
      },
      required: ['mediaType', 'displayName'],
    },
  },
  {
    Name: MEDIA_TOOL_NAMES.CloseMedia,
    Description: 'Close a media item tab by id.',
    ParametersSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Item id from Media_ShowMedia.' },
      },
      required: ['id'],
    },
  },
  {
    Name: MEDIA_TOOL_NAMES.PlayMedia,
    Description: 'Activate a media tab and request playback for audio/video.',
    ParametersSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Item id.' },
      },
      required: ['id'],
    },
  },
  {
    Name: MEDIA_TOOL_NAMES.Highlight,
    Description: 'Highlight a region on a media item using fractional coordinates (0..1).',
    ParametersSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Item id.' },
        x: { type: 'number', description: 'Left (0..1).' },
        y: { type: 'number', description: 'Top (0..1).' },
        w: { type: 'number', description: 'Width (0..1).' },
        h: { type: 'number', description: 'Height (0..1).' },
        label: { type: 'string', description: 'Optional label.' },
      },
      required: ['id', 'x', 'y', 'w', 'h'],
    },
  },
  {
    Name: MEDIA_TOOL_NAMES.ClearAll,
    Description: 'Remove all items from the Media surface.',
    ParametersSchema: { type: 'object', properties: {} },
  },
];
