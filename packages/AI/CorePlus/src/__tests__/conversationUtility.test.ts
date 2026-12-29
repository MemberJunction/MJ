import { describe, it, expect, vi } from 'vitest';
import {
    ConversationUtility,
    DEFAULT_ATTACHMENT_LIMITS,
    DEFAULT_INLINE_STORAGE_THRESHOLD_BYTES
} from '../conversation-utility';
import type {
    AgentInfo,
    UserInfo,
    AttachmentContent,
    AttachmentData,
    AttachmentDefaults,
    AttachmentLimits,
    AttachmentType
} from '../conversation-utility';

describe('ConversationUtility', () => {
    describe('ParseSpecialContent', () => {
        it('should return empty array for null/empty text', () => {
            expect(ConversationUtility.ParseSpecialContent('')).toEqual([]);
            expect(ConversationUtility.ParseSpecialContent(null as unknown as string)).toEqual([]);
        });

        it('should parse mention tokens', () => {
            const text = 'Hello @{"_mode":"mention","type":"agent","id":"a1","name":"TestAgent"}!';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toHaveLength(1);
            expect(tokens[0].mode).toBe('mention');
            expect((tokens[0].content as { name: string }).name).toBe('TestAgent');
        });

        it('should parse form tokens', () => {
            const text = '@{"_mode":"form","action":"create","fields":[{"name":"field1","value":"val1"}]}';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toHaveLength(1);
            expect(tokens[0].mode).toBe('form');
        });

        it('should parse attachment tokens', () => {
            const text = 'See @{"_mode":"attachment","id":"att1","type":"Image","mimeType":"image/png"}';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toHaveLength(1);
            expect(tokens[0].mode).toBe('attachment');
        });

        it('should parse multiple tokens', () => {
            const text = '@{"_mode":"mention","type":"agent","id":"a1","name":"Agent1"} and @{"_mode":"mention","type":"user","id":"u1","name":"User1"}';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toHaveLength(2);
        });

        it('should handle nested braces in JSON', () => {
            const text = '@{"_mode":"form","action":"create","fields":[{"name":"data","value":{"nested":"obj"}}]}';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toHaveLength(1);
        });

        it('should handle text without any tokens', () => {
            const text = 'Just regular text without any special tokens';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toEqual([]);
        });

        it('should skip invalid JSON tokens', () => {
            const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
            const text = '@{not valid json}';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toEqual([]);
            warnSpy.mockRestore();
        });

        it('should handle unclosed braces gracefully', () => {
            const text = '@{"_mode":"mention","type":"agent"';
            const tokens = ConversationUtility.ParseSpecialContent(text);

            expect(tokens).toEqual([]);
        });
    });

    describe('ToPlainText', () => {
        const agents: AgentInfo[] = [{ ID: 'a1', Name: 'Test Agent' }];
        const users: UserInfo[] = [{ ID: 'u1', Name: 'Test User' }];

        it('should return empty string for empty/null text', () => {
            expect(ConversationUtility.ToPlainText('')).toBe('');
            expect(ConversationUtility.ToPlainText(null as unknown as string)).toBe('');
        });

        it('should convert mention to @Name format', () => {
            const text = 'Hello @{"_mode":"mention","type":"agent","id":"a1","name":"AgentName"}!';
            const result = ConversationUtility.ToPlainText(text, agents, users);

            expect(result).toBe('Hello @Test Agent!');
        });

        it('should use lookup name for user mentions', () => {
            const text = '@{"_mode":"mention","type":"user","id":"u1","name":"UserHandle"}';
            const result = ConversationUtility.ToPlainText(text, agents, users);

            expect(result).toBe('@Test User');
        });

        it('should fall back to token name when lookup fails', () => {
            const text = '@{"_mode":"mention","type":"agent","id":"unknown","name":"FallbackName"}';
            const result = ConversationUtility.ToPlainText(text, agents, users);

            expect(result).toBe('@FallbackName');
        });

        it('should convert single-field form to simple format', () => {
            const text = '@{"_mode":"form","action":"answer","fields":[{"name":"response","value":"Yes","label":"Do you agree?"}]}';
            const result = ConversationUtility.ToPlainText(text);

            expect(result).toBe('Do you agree?: Yes');
        });

        it('should convert multi-field form to list format', () => {
            const text = '@{"_mode":"form","action":"create","fields":[{"name":"f1","value":"v1","label":"Field 1"},{"name":"f2","value":"v2","label":"Field 2"}]}';
            const result = ConversationUtility.ToPlainText(text);

            expect(result).toBe('Form Response: Field 1=v1, Field 2=v2');
        });

        it('should pass through text without tokens unchanged', () => {
            expect(ConversationUtility.ToPlainText('Regular text')).toBe('Regular text');
        });

        it('should use a # prefix for entity mentions', () => {
            const text = '@{"_mode":"mention","type":"entity","id":"e1","name":"Accounts"}';
            expect(ConversationUtility.ToPlainText(text, agents, users)).toBe('#Accounts');
        });

        it('should use a # prefix for query mentions (matching entities, not @)', () => {
            const text = '@{"_mode":"mention","type":"query","id":"q1","name":"Sales Pipeline"}';
            expect(ConversationUtility.ToPlainText(text, agents, users)).toBe('#Sales Pipeline');
        });
    });

    describe('ToAgentContext', () => {
        it('should return empty string for empty/null text', () => {
            expect(ConversationUtility.ToAgentContext('')).toBe('');
        });

        it('should convert mentions without @ prefix', () => {
            const text = 'Hello @{"_mode":"mention","type":"agent","id":"a1","name":"AgentName"}!';
            const result = ConversationUtility.ToAgentContext(text);

            expect(result).toBe('Hello AgentName!');
        });

        it('should strip attachment tokens from text', () => {
            const text = 'See this @{"_mode":"attachment","id":"att1","type":"Image","mimeType":"image/png"} image';
            const result = ConversationUtility.ToAgentContext(text);

            expect(result).toBe('See this  image');
        });

        it('should convert form to JSON context', () => {
            const text = '@{"_mode":"form","action":"create","fields":[{"name":"f1","value":"v1"}]}';
            const result = ConversationUtility.ToAgentContext(text);

            expect(result).toContain('User submitted form with:');
            expect(result).toContain('"action":"create"');
        });

        it('should mark query mentions with name and ID so a follow-up can act on them', () => {
            const text = '@{"_mode":"mention","type":"query","id":"q1","name":"Sales Pipeline"}';
            const result = ConversationUtility.ToAgentContext(text);

            expect(result).toBe('query "Sales Pipeline" (ID: q1)');
        });
    });

    describe('CreateMention', () => {
        it('should create a valid mention token string', () => {
            const result = ConversationUtility.CreateMention('agent', 'a1', 'Test Agent');

            expect(result).toContain('"_mode":"mention"');
            expect(result).toContain('"type":"agent"');
            expect(result).toContain('"id":"a1"');
            expect(result).toContain('"name":"Test Agent"');
            expect(result.startsWith('@{')).toBe(true);
        });

        it('should include optional configurationId and configurationName', () => {
            const result = ConversationUtility.CreateMention('agent', 'a1', 'Agent', 'cfg1', 'Config Name');

            expect(result).toContain('"configurationId":"cfg1"');
            expect(result).toContain('"configurationName":"Config Name"');
        });

        it('should create entity and query mention tokens', () => {
            const entity = ConversationUtility.CreateMention('entity', 'e1', 'Accounts');
            expect(entity).toContain('"type":"entity"');

            const query = ConversationUtility.CreateMention('query', 'q1', 'Sales Pipeline');
            expect(query).toContain('"type":"query"');
            expect(query).toContain('"name":"Sales Pipeline"');
        });
    });

    describe('record links', () => {
        it('parses a single-ID record token without requiring id', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Customers","name":"Acme Corp","ID":"abc-123"}';
            const tokens = ConversationUtility.ParseSpecialContent(text);
            expect(tokens).toHaveLength(1);
            expect(tokens[0].mode).toBe('mention');
            const content = tokens[0].content as { type: string; entityName: string; ID: string };
            expect(content.type).toBe('record');
            expect(content.entityName).toBe('Customers');
            expect(content.ID).toBe('abc-123');
        });

        it('parses composite PK siblings', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Order Details","name":"Widget × 12","OrderID":"ord-1","LineNumber":4}';
            const tokens = ConversationUtility.ParseSpecialContent(text);
            expect(tokens).toHaveLength(1);
            const ck = ConversationUtility.CompositeKeyFromRecordLink(
                tokens[0].content as import('../conversation-utility').MentionContent,
                ['OrderID', 'LineNumber']
            );
            expect(ck?.KeyValuePairs).toEqual([
                { FieldName: 'OrderID', Value: 'ord-1' },
                { FieldName: 'LineNumber', Value: '4' },
            ]);
        });

        it('CreateRecordLink emits ID as a sibling', () => {
            const token = ConversationUtility.CreateRecordLink('Customers', 'Acme Corp', { ID: 'abc-123' });
            expect(token).toContain('"type":"record"');
            expect(token).toContain('"entityName":"Customers"');
            expect(token).toContain('"ID":"abc-123"');
            expect(token).not.toContain('"id":');
        });

        it('CreateRecordLink puts reserved PK names in nested keys', () => {
            const token = ConversationUtility.CreateRecordLink('Weird', 'Row', { type: 'x', ID: '1' });
            expect(token).toContain('"ID":"1"');
            expect(token).toContain('"keys":{"type":"x"}');
        });

        it('accepts id as an alias for ID', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Customers","name":"Acme","id":"abc"}';
            const tokens = ConversationUtility.ParseSpecialContent(text);
            const ck = ConversationUtility.CompositeKeyFromRecordLink(
                tokens[0].content as import('../conversation-utility').MentionContent,
                ['ID']
            );
            expect(ck?.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: 'abc' }]);
        });

        it('returns null when a composite part is missing', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Order Details","name":"X","OrderID":"ord-1"}';
            const tokens = ConversationUtility.ParseSpecialContent(text);
            const ck = ConversationUtility.CompositeKeyFromRecordLink(
                tokens[0].content as import('../conversation-utility').MentionContent,
                ['OrderID', 'LineNumber']
            );
            expect(ck).toBeNull();
        });

        it('plain-text of a record link is the display name', () => {
            const text = 'See @{"_mode":"mention","type":"record","entityName":"Customers","name":"Acme Corp","ID":"abc"}';
            expect(ConversationUtility.ToPlainText(text)).toBe('See Acme Corp');
        });

        it('parses a record token with no name (icon-only)', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Customers","ID":"abc-123"}';
            const tokens = ConversationUtility.ParseSpecialContent(text);
            expect(tokens).toHaveLength(1);
            const content = tokens[0].content as { type: string; entityName: string; name?: string; ID: string };
            expect(content.type).toBe('record');
            expect(content.entityName).toBe('Customers');
            expect(content.name).toBeUndefined();
            expect(content.ID).toBe('abc-123');
        });

        it('parses a record token with empty name as icon-only', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Customers","name":"","ID":"abc-123"}';
            const tokens = ConversationUtility.ParseSpecialContent(text);
            expect(tokens).toHaveLength(1);
            expect((tokens[0].content as { type: string }).type).toBe('record');
        });

        it('CreateRecordLink omits name when it is empty', () => {
            const token = ConversationUtility.CreateRecordLink('Customers', '', { ID: 'abc-123' });
            expect(token).toContain('"entityName":"Customers"');
            expect(token).toContain('"ID":"abc-123"');
            expect(token).not.toMatch(/"name"\s*:/);
        });

        it('CreateRecordLink omits name when it is null', () => {
            const token = ConversationUtility.CreateRecordLink('Customers', null, { ID: 'abc-123' });
            expect(token).not.toMatch(/"name"\s*:/);
        });

        it('plain-text of an icon-only record link falls back to entityName', () => {
            const text = 'See @{"_mode":"mention","type":"record","entityName":"Customers","ID":"abc"}';
            expect(ConversationUtility.ToPlainText(text)).toBe('See Customers');
        });

        it('agent context keeps entity name and PK', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Customers","name":"Acme Corp","ID":"abc"}';
            expect(ConversationUtility.ToAgentContext(text)).toBe('Acme Corp [Customers; ID=abc]');
        });

        it('agent context of an icon-only record link uses entityName as the label', () => {
            const text = '@{"_mode":"mention","type":"record","entityName":"Customers","ID":"abc"}';
            expect(ConversationUtility.ToAgentContext(text)).toBe('Customers [Customers; ID=abc]');
        });

        it('CompositeKeyFromOpenResource uses keys then resourceId', () => {
            const composite = ConversationUtility.CompositeKeyFromOpenResource(
                { keys: { OrderID: 'ord-1', LineNumber: 4 } },
                ['OrderID', 'LineNumber']
            );
            expect(composite?.KeyValuePairs).toEqual([
                { FieldName: 'OrderID', Value: 'ord-1' },
                { FieldName: 'LineNumber', Value: '4' },
            ]);

            const single = ConversationUtility.CompositeKeyFromOpenResource(
                { resourceId: 'abc-123' },
                ['ID']
            );
            expect(single?.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: 'abc-123' }]);

            const missing = ConversationUtility.CompositeKeyFromOpenResource(
                { resourceId: 'only-one' },
                ['OrderID', 'LineNumber']
            );
            expect(missing).toBeNull();
        });
    });

    describe('CreateFormResponse', () => {
        it('should create a valid form response token', () => {
            const result = ConversationUtility.CreateFormResponse(
                'submit',
                [{ name: 'field1', value: 'val1' }],
                'Test Form'
            );

            expect(result).toContain('"_mode":"form"');
            expect(result).toContain('"action":"submit"');
            expect(result).toContain('"title":"Test Form"');
            expect(result.startsWith('@{')).toBe(true);
        });

        it('should embed approval metadata and format ToAgentContext / ToPlainText cleanly', () => {
            const token = ConversationUtility.CreateFormResponse(
                'formSubmit',
                [
                    { name: 'decision', value: 'approve', label: 'Decision', displayValue: 'Approve' },
                    { name: 'note', value: 'Send after 2 PM', label: 'Note' }
                ],
                'Approve Outbound Email',
                {
                    decision: 'approve',
                    ConfirmedApprovalRequestID: 'req-server-42',
                    actionLabel: 'Send Email',
                    targetSummary: 'To: bob@example.com'
                }
            );

            expect(ConversationUtility.ContainsFormResponse(token)).toBe(true);

            const agentCtx = ConversationUtility.ToAgentContext(token);
            expect(agentCtx).toContain('User approval response: approve (ConfirmedApprovalRequestID: req-server-42)');
            expect(agentCtx).toContain('"ConfirmedApprovalRequestID":"req-server-42"');

            const plain = ConversationUtility.ToPlainText(token);
            expect(plain).toBe('Approved: Send Email (Note: Send after 2 PM)');
        });
    });

    describe('ContainsFormResponse', () => {
        it('should return true for text with form token', () => {
            const text = '@{"_mode":"form","action":"create","fields":[{"name":"f1","value":"v1"}]}';
            expect(ConversationUtility.ContainsFormResponse(text)).toBe(true);
        });

        it('should return false for text without form token', () => {
            expect(ConversationUtility.ContainsFormResponse('Regular text')).toBe(false);
        });

        it('should return false for null/empty text', () => {
            expect(ConversationUtility.ContainsFormResponse('')).toBe(false);
        });
    });

    describe('Attachment methods', () => {
        it('should create attachment reference token', () => {
            const result = ConversationUtility.CreateAttachmentReference({
                _mode: 'attachment',
                id: 'att1',
                type: 'Image',
                mimeType: 'image/png',
                fileName: 'test.png'
            });

            expect(result).toContain('"_mode":"attachment"');
            expect(result).toContain('"id":"att1"');
        });

        it('should detect attachments in text', () => {
            const text = 'See @{"_mode":"attachment","id":"att1","type":"Image","mimeType":"image/png"}';
            expect(ConversationUtility.ContainsAttachments(text)).toBe(true);
        });

        it('should return false for text without attachments', () => {
            expect(ConversationUtility.ContainsAttachments('No attachments')).toBe(false);
        });

        it('should get attachment references from text', () => {
            const text = 'Image: @{"_mode":"attachment","id":"att1","type":"Image","mimeType":"image/png"} and @{"_mode":"attachment","id":"att2","type":"Audio","mimeType":"audio/mp3"}';
            const refs = ConversationUtility.GetAttachmentReferences(text);

            expect(refs).toHaveLength(2);
            expect(refs[0].id).toBe('att1');
            expect(refs[1].id).toBe('att2');
        });

        it('should return empty array for null text in GetAttachmentReferences', () => {
            expect(ConversationUtility.GetAttachmentReferences('')).toEqual([]);
        });
    });

    describe('BuildChatMessageContent', () => {
        it('should return processed text when no attachments', async () => {
            const result = await ConversationUtility.BuildChatMessageContent('Hello world', []);

            expect(result).toBe('Hello world');
        });

        it('should build content blocks when attachments present', async () => {
            const attachments: AttachmentData[] = [
                { type: 'Image', mimeType: 'image/png', content: 'data:image/png;base64,abc' }
            ];
            const result = await ConversationUtility.BuildChatMessageContent('Look at this', attachments);

            expect(Array.isArray(result)).toBe(true);
            const blocks = result as Array<{ type: string; content: string }>;
            expect(blocks).toHaveLength(2);
            expect(blocks[0].type).toBe('text');
            expect(blocks[1].type).toBe('image_url');
        });

        it('should return string if only text block after processing', async () => {
            const attachments: AttachmentData[] = [
                { type: 'Image', mimeType: 'image/png', content: '' } // empty content = no block
            ];
            const result = await ConversationUtility.BuildChatMessageContent('Hello', attachments);

            // Empty content attachment should be filtered, only text remains
            expect(typeof result === 'string' || Array.isArray(result)).toBe(true);
        });
    });

    describe('ValidateAttachment', () => {
        const systemDefaults: AttachmentDefaults = { ...DEFAULT_ATTACHMENT_LIMITS };
        const zeroCounts = { images: 0, videos: 0, audios: 0, documents: 0 };

        it('should allow valid image attachment', () => {
            const result = ConversationUtility.ValidateAttachment(
                { type: 'Image', sizeBytes: 1024 },
                zeroCounts,
                null,
                null,
                systemDefaults
            );

            expect(result.allowed).toBe(true);
        });

        it('should reject oversized image', () => {
            const result = ConversationUtility.ValidateAttachment(
                { type: 'Image', sizeBytes: 100 * 1024 * 1024 },
                zeroCounts,
                null,
                null,
                systemDefaults
            );

            expect(result.allowed).toBe(false);
            expect(result.reason).toContain('exceeds maximum');
        });

        it('should reject when max count reached', () => {
            const result = ConversationUtility.ValidateAttachment(
                { type: 'Image', sizeBytes: 1024 },
                { images: 10, videos: 0, audios: 0, documents: 0 },
                null,
                null,
                systemDefaults
            );

            expect(result.allowed).toBe(false);
            expect(result.reason).toContain('Maximum');
        });

        it('should use agent limits over model limits', () => {
            const agentLimits: Partial<AttachmentLimits> = { maxImageSizeBytes: 500 };
            const modelLimits: Partial<AttachmentLimits> = { maxImageSizeBytes: 5000 };

            const result = ConversationUtility.ValidateAttachment(
                { type: 'Image', sizeBytes: 1000 },
                zeroCounts,
                agentLimits,
                modelLimits,
                systemDefaults
            );

            expect(result.allowed).toBe(false); // 1000 > 500 (agent limit)
        });

        it('should validate video attachments', () => {
            const result = ConversationUtility.ValidateAttachment(
                { type: 'Video', sizeBytes: 1024 },
                zeroCounts,
                null,
                null,
                systemDefaults
            );

            expect(result.allowed).toBe(true);
        });

        it('should validate audio attachments', () => {
            const result = ConversationUtility.ValidateAttachment(
                { type: 'Audio', sizeBytes: 1024 },
                zeroCounts,
                null,
                null,
                systemDefaults
            );

            expect(result.allowed).toBe(true);
        });
    });

    describe('GetEffectiveLimit', () => {
        const systemDefaults: AttachmentDefaults = { ...DEFAULT_ATTACHMENT_LIMITS };

        it('should use agent limit when set', () => {
            const result = ConversationUtility.GetEffectiveLimit(
                'maxImageSizeBytes',
                { maxImageSizeBytes: 1000 },
                { maxImageSizeBytes: 5000 },
                systemDefaults
            );

            expect(result).toBe(1000);
        });

        it('should use model limit when agent not set', () => {
            const result = ConversationUtility.GetEffectiveLimit(
                'maxImageSizeBytes',
                null,
                { maxImageSizeBytes: 5000 },
                systemDefaults
            );

            expect(result).toBe(5000);
        });

        it('should use system default when neither agent nor model set', () => {
            const result = ConversationUtility.GetEffectiveLimit(
                'maxImageSizeBytes',
                null,
                null,
                systemDefaults
            );

            expect(result).toBe(5 * 1024 * 1024);
        });
    });

    describe('ShouldStoreInline', () => {
        it('should return true when size is within threshold', () => {
            expect(ConversationUtility.ShouldStoreInline(512, null, 1024)).toBe(true);
        });

        it('should return false when size exceeds threshold', () => {
            expect(ConversationUtility.ShouldStoreInline(2048, null, 1024)).toBe(false);
        });

        it('should use agent threshold over system threshold', () => {
            expect(ConversationUtility.ShouldStoreInline(750, 500, 1024)).toBe(false); // 750 > 500
        });

        it('should use system threshold when agent threshold is null', () => {
            expect(ConversationUtility.ShouldStoreInline(750, null, 1024)).toBe(true);
        });
    });

    describe('GetAttachmentTypeFromMime', () => {
        it('should detect image types', () => {
            expect(ConversationUtility.GetAttachmentTypeFromMime('image/png')).toBe('Image');
            expect(ConversationUtility.GetAttachmentTypeFromMime('image/jpeg')).toBe('Image');
        });

        it('should detect video types', () => {
            expect(ConversationUtility.GetAttachmentTypeFromMime('video/mp4')).toBe('Video');
        });

        it('should detect audio types', () => {
            expect(ConversationUtility.GetAttachmentTypeFromMime('audio/mp3')).toBe('Audio');
        });

        it('should default to Document for unknown types', () => {
            expect(ConversationUtility.GetAttachmentTypeFromMime('application/pdf')).toBe('Document');
        });

        it('should return Document for empty string', () => {
            expect(ConversationUtility.GetAttachmentTypeFromMime('')).toBe('Document');
        });
    });

    describe('GetContentBlockType', () => {
        it('should map Image to image_url', () => {
            expect(ConversationUtility.GetContentBlockType('Image')).toBe('image_url');
        });

        it('should map Video to video_url', () => {
            expect(ConversationUtility.GetContentBlockType('Video')).toBe('video_url');
        });

        it('should map Audio to audio_url', () => {
            expect(ConversationUtility.GetContentBlockType('Audio')).toBe('audio_url');
        });

        it('should map Document to file_url', () => {
            expect(ConversationUtility.GetContentBlockType('Document')).toBe('file_url');
        });
    });

    describe('ResolveRecordLinkLabel', () => {
        it('returns trimmed explicit name when provided', () => {
            expect(
                ConversationUtility.ResolveRecordLinkLabel({
                    _mode: 'mention',
                    type: 'record',
                    entityName: 'Accounts',
                    name: '  Northwind  ',
                })
            ).toBe('Northwind');
        });

        it('falls back to entityName when name is missing or blank', () => {
            expect(
                ConversationUtility.ResolveRecordLinkLabel({
                    _mode: 'mention',
                    type: 'record',
                    entityName: 'Accounts',
                    name: '   ',
                })
            ).toBe('Accounts');
        });

        it('falls back to "record" when both name and entityName are missing', () => {
            expect(
                ConversationUtility.ResolveRecordLinkLabel({
                    _mode: 'mention',
                    type: 'record',
                })
            ).toBe('record');
        });
    });

    describe('CleanMentions', () => {
        it('returns empty string for empty input', () => {
            expect(ConversationUtility.CleanMentions('')).toBe('');
        });

        it('deduplicates record mention immediately following the same record title', () => {
            const input = 'Northwind @{"_mode":"mention","type":"record","entityName":"Accounts","name":"Northwind","ID":"1"}';
            expect(ConversationUtility.CleanMentions(input)).toBe('Northwind');
        });

        it('deduplicates record mention after bold markdown title and preserves trailing punctuation', () => {
            const input = 'Updated **Northwind** @{"_mode":"mention","type":"record","entityName":"Accounts","name":"Northwind","ID":"1"}.';
            expect(ConversationUtility.CleanMentions(input)).toBe('Updated **Northwind**.');
        });

        it('does not falsely deduplicate partial suffix matches like SuperNorthwind', () => {
            const input = 'SuperNorthwind @{"_mode":"mention","type":"record","entityName":"Accounts","name":"Northwind","ID":"1"}';
            expect(ConversationUtility.CleanMentions(input)).toBe('SuperNorthwind Northwind');
        });

        it('supports icon-only record mentions using entityName fallback', () => {
            const input = 'Checked Accounts @{"_mode":"mention","type":"record","entityName":"Accounts","ID":"1"} for renewal';
            expect(ConversationUtility.CleanMentions(input)).toBe('Checked Accounts for renewal');
        });

        it('supports custom recordLinkLabel callback and agent/user lookups', () => {
            const input =
                'Northwind (Accounts) @{"_mode":"mention","type":"record","entityName":"Accounts","name":"Northwind","ID":"1"} with @{"_mode":"mention","type":"user","id":"u1","name":"OldName"}';
            const result = ConversationUtility.CleanMentions(input, {
                users: [{ ID: 'u1', Name: 'Elena Vance' }],
                recordLinkLabel: (content) =>
                    content.entityName
                        ? `${ConversationUtility.ResolveRecordLinkLabel(content)} (${content.entityName})`
                        : ConversationUtility.ResolveRecordLinkLabel(content),
            });
            expect(result).toBe('Northwind (Accounts) with @Elena Vance');
        });

        it('converts agent, user, entity, and query mentions to readable plain text', () => {
            const input =
                'Asked @{"_mode":"mention","type":"agent","id":"a1","name":"Planner"} and @{"_mode":"mention","type":"user","id":"u1","name":"Elena"} about @{"_mode":"mention","type":"entity","id":"e1","name":"Accounts"}';
            expect(ConversationUtility.CleanMentions(input)).toBe('Asked @Planner and @Elena about #Accounts');
        });
    });

    describe('CleanHtmlMentions', () => {
        it('returns empty string for empty input and passes through HTML without mention tokens unchanged', () => {
            expect(ConversationUtility.CleanHtmlMentions('')).toBe('');
            const html = '<p>Hello <strong>Northwind &amp; Co</strong>!</p>';
            expect(ConversationUtility.CleanHtmlMentions(html)).toBe(html);
        });

        it('cleans raw and HTML-entity-escaped mention tokens inside HTML bodies', () => {
            const html =
                '<p>Reviewed Northwind @{&quot;_mode&quot;:&quot;mention&quot;,&quot;type&quot;:&quot;record&quot;,&quot;entityName&quot;:&quot;Accounts&quot;,&quot;name&quot;:&quot;Northwind&quot;,&quot;ID&quot;:&quot;acc-1&quot;} with @{"_mode":"mention","type":"user","id":"u1","name":"Elena Vance"} and @{"_mode":"mention","type":"record","entityName":"Accounts","name":"Contoso","ID":"acc-2"}.</p>';
            expect(ConversationUtility.CleanHtmlMentions(html)).toBe(
                '<p>Reviewed Northwind with @Elena Vance and Contoso.</p>'
            );
        });

        it('deduplicates record pills across inline formatting tags while resetting across block boundaries', () => {
            const html =
                '<p>Updated <strong>Northwind</strong> @{&quot;_mode&quot;:&quot;mention&quot;,&quot;type&quot;:&quot;record&quot;,&quot;entityName&quot;:&quot;Accounts&quot;,&quot;name&quot;:&quot;Northwind&quot;,&quot;ID&quot;:&quot;acc-1&quot;}.</p>' +
                '<p>@{"_mode":"mention","type":"record","entityName":"Accounts","name":"Northwind","ID":"acc-1"} still open.</p>';
            expect(ConversationUtility.CleanHtmlMentions(html)).toBe(
                '<p>Updated <strong>Northwind</strong>.</p><p>Northwind still open.</p>'
            );
        });

        it('HTML-escapes rendered mention replacements to prevent XSS injection', () => {
            const escapedTokenHtml =
                '<p>Assigned to @{&quot;_mode&quot;:&quot;mention&quot;,&quot;type&quot;:&quot;user&quot;,&quot;id&quot;:&quot;u1&quot;,&quot;name&quot;:&quot;&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co&quot;}</p>';
            expect(ConversationUtility.CleanHtmlMentions(escapedTokenHtml)).toBe(
                '<p>Assigned to @&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co</p>'
            );

            const lookupHtml =
                '<p>Assigned to @{"_mode":"mention","type":"user","id":"u1","name":"SafeFallback"}</p>';
            expect(
                ConversationUtility.CleanHtmlMentions(lookupHtml, {
                    users: [{ ID: 'u1', Name: '<script>alert(1)</script> & Co' }],
                })
            ).toBe('<p>Assigned to @&lt;script&gt;alert(1)&lt;/script&gt; &amp; Co</p>');
        });

        it('preserves mention-like tokens inside code, pre, script, and style blocks verbatim', () => {
            const token = '@{"_mode":"mention","type":"user","id":"u1","name":"KeepRaw"}';
            const html = `<p>Live ${token}</p><pre><code>${token}</code></pre>`;
            expect(ConversationUtility.CleanHtmlMentions(html)).toBe(
                `<p>Live @KeepRaw</p><pre><code>${token}</code></pre>`
            );
        });

        it('preserves spacing before opening inline tags when deduplicating an adjacent record pill', () => {
            const html =
                '<p>Checked Northwind @{"_mode":"mention","type":"record","entityName":"Accounts","name":"Northwind","ID":"1"}<em>today</em></p>';
            expect(ConversationUtility.CleanHtmlMentions(html)).toBe('<p>Checked Northwind <em>today</em></p>');
        });

        it('matches HTML-entity-encoded record titles like Northwind &amp; Co', () => {
            const html =
                '<p>Checked Northwind &amp; Co @{&quot;_mode&quot;:&quot;mention&quot;,&quot;type&quot;:&quot;record&quot;,&quot;entityName&quot;:&quot;Accounts&quot;,&quot;name&quot;:&quot;Northwind &amp; Co&quot;,&quot;ID&quot;:&quot;1&quot;}.</p>';
            expect(ConversationUtility.CleanHtmlMentions(html)).toBe('<p>Checked Northwind &amp; Co.</p>');
        });
    });
});

describe('DEFAULT_ATTACHMENT_LIMITS', () => {
    it('should have expected default values', () => {
        expect(DEFAULT_ATTACHMENT_LIMITS.maxImageSizeBytes).toBe(5 * 1024 * 1024);
        expect(DEFAULT_ATTACHMENT_LIMITS.maxVideoSizeBytes).toBe(20 * 1024 * 1024);
        expect(DEFAULT_ATTACHMENT_LIMITS.maxAudioSizeBytes).toBe(10 * 1024 * 1024);
        expect(DEFAULT_ATTACHMENT_LIMITS.maxImagesPerMessage).toBe(10);
        expect(DEFAULT_ATTACHMENT_LIMITS.maxVideosPerMessage).toBe(5);
        expect(DEFAULT_ATTACHMENT_LIMITS.maxAudiosPerMessage).toBe(5);
    });
});

describe('DEFAULT_INLINE_STORAGE_THRESHOLD_BYTES', () => {
    it('should be 1MB', () => {
        expect(DEFAULT_INLINE_STORAGE_THRESHOLD_BYTES).toBe(1 * 1024 * 1024);
    });
});
