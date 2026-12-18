/**
 * Unit tests for slack-block-builder.ts — rich Block Kit response builder.
 */
import type { ComposeEmailCommand } from '@memberjunction/ai-core-plus';
import { describe, it, expect } from 'vitest';
import {
    BuildRichResponse,
    BuildAgentContextBlock,
    BuildTextBlocks,
    BuildArtifactCard,
    BuildActionButtons,
    BuildMediaBlocks,
    BuildErrorBlocks,
    BuildMetadataFooter,
    BuildDivider,
    BuildResponseForm,
    BuildFormModal,
    BuildNotificationBlocks,
    GetFullResponseText,
} from '../slack/slack-block-builder.js';
import type { ArtifactPreview, DataPreview } from '../base/types.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function createMockAgent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        Name: 'Test Agent',
        LogoURL: null,
        ...overrides
    };
}

function createMockResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        success: true,
        payload: 'Test response',
        agentRun: {
            StartedAt: new Date('2025-01-01T00:00:00Z'),
            CompletedAt: new Date('2025-01-01T00:00:04.2Z'),
            Steps: [{ StepNumber: 1 }],
            TotalTokensUsed: 1240,
        },
        ...overrides
    };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('slack-block-builder', () => {
    describe('buildAgentContextBlock', () => {
        it('should create a context block with agent name', () => {
            const agent = createMockAgent({ Name: 'Sage' });
            const block = BuildAgentContextBlock(agent as never);

            expect(block.type).toBe('context');
            const elements = block.elements as Record<string, unknown>[];
            expect(elements.length).toBeGreaterThan(0);
            const textEl = elements.find(e => (e as Record<string, unknown>).type === 'mrkdwn');
            expect((textEl as Record<string, unknown>).text).toBe('*Sage*');
        });

        it('should include image element when LogoURL is HTTPS', () => {
            const agent = createMockAgent({
                Name: 'Research Agent',
                LogoURL: 'https://example.com/avatar.png'
            });
            const block = BuildAgentContextBlock(agent as never);
            const elements = block.elements as Record<string, unknown>[];
            const imageEl = elements.find(e => (e as Record<string, unknown>).type === 'image');
            expect(imageEl).toBeDefined();
            expect((imageEl as Record<string, unknown>).image_url).toBe('https://example.com/avatar.png');
        });

        it('should NOT include image element for non-HTTPS URLs', () => {
            const agent = createMockAgent({ LogoURL: 'http://insecure.com/avatar.png' });
            const block = BuildAgentContextBlock(agent as never);
            const elements = block.elements as Record<string, unknown>[];
            const imageEl = elements.find(e => (e as Record<string, unknown>).type === 'image');
            expect(imageEl).toBeUndefined();
        });

        it('should NOT include image element for data URIs', () => {
            const agent = createMockAgent({ LogoURL: 'data:image/png;base64,abc123' });
            const block = BuildAgentContextBlock(agent as never);
            const elements = block.elements as Record<string, unknown>[];
            const imageEl = elements.find(e => (e as Record<string, unknown>).type === 'image');
            expect(imageEl).toBeUndefined();
        });

        it('should handle null Name gracefully', () => {
            const agent = createMockAgent({ Name: null });
            const block = BuildAgentContextBlock(agent as never);
            const elements = block.elements as Record<string, unknown>[];
            const textEl = elements.find(e => (e as Record<string, unknown>).type === 'mrkdwn');
            expect((textEl as Record<string, unknown>).text).toBe('*Agent*');
        });
    });

    describe('buildTextBlocks', () => {
        it('should convert markdown to Block Kit sections', () => {
            const blocks = BuildTextBlocks('Hello **world**');
            expect(blocks.length).toBeGreaterThan(0);
            expect(blocks[0].type).toBe('section');
        });

        it('should handle empty text', () => {
            const blocks = BuildTextBlocks('');
            expect(blocks.length).toBeGreaterThan(0); // At least the fallback block
        });
    });

    describe('buildArtifactCard', () => {
        it('should render title as header block', () => {
            const blocks = BuildArtifactCard({
                Title: 'Research Report',
                Summary: 'Key findings from the analysis'
            });
            const headerBlock = blocks.find(b => b.type === 'header');
            expect(headerBlock).toBeDefined();
            expect(((headerBlock as Record<string, unknown>).text as Record<string, unknown>).text).toBe('Research Report');
        });

        it('should render summary as section block', () => {
            const blocks = BuildArtifactCard({ Title: 'Test', Summary: 'A summary' });
            const sectionBlock = blocks.find(b =>
                b.type === 'section' &&
                ((b as Record<string, unknown>).text as Record<string, unknown>).text === 'A summary'
            );
            expect(sectionBlock).toBeDefined();
        });

        it('should render sources as context block', () => {
            const blocks = BuildArtifactCard({
                Title: 'Test',
                Sources: [
                    { Title: 'Wikipedia', URL: 'https://wikipedia.org' },
                    { Title: 'ArXiv', URL: 'https://arxiv.org' }
                ]
            });
            const contextBlock = blocks.find(b => b.type === 'context');
            expect(contextBlock).toBeDefined();
            const elements = (contextBlock as Record<string, unknown>).elements as Record<string, unknown>[];
            expect((elements[0].text as string)).toContain('Wikipedia');
            expect((elements[0].text as string)).toContain('ArXiv');
        });

        it('should render view button when URL is provided', () => {
            const blocks = BuildArtifactCard({ Title: 'Test', URL: 'https://example.com/report' });
            const actionsBlock = blocks.find(b => b.type === 'actions');
            expect(actionsBlock).toBeDefined();
        });

        it('should limit sections to 5', () => {
            const sections = Array.from({ length: 10 }, (_, i) => ({
                Heading: `Section ${i}`,
                Content: `Content ${i}`
            }));
            const blocks = BuildArtifactCard({ Title: 'Test', Sections: sections });
            const sectionBlocks = blocks.filter(b => b.type === 'section');
            expect(sectionBlocks.length).toBeLessThanOrEqual(5);
        });
    });

    describe('BuildActionButtons', () => {
        it('should create URL buttons for open:url commands', () => {
            const commands = [
                { type: 'open:url' as const, label: 'Visit', url: 'https://example.com' }
            ];
            const blocks = BuildActionButtons(commands);
            expect(blocks).toHaveLength(1);
            expect(blocks[0].type).toBe('actions');
            const elements = (blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[];
            expect(elements[0].url).toBe('https://example.com');
        });

        it('should render open:resource as info context when no explorer URL', () => {
            const commands = [
                { type: 'open:resource' as const, label: 'View Customer', resourceType: 'Record' as const, entityName: 'Customers', resourceId: '123' }
            ];
            const blocks = BuildActionButtons(commands);
            // No buttons (no URL), just a context block with resource info
            expect(blocks).toHaveLength(1);
            expect(blocks[0].type).toBe('context');
            const elements = (blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[];
            expect(elements[0].text).toContain('View Customer');
            expect(elements[0].text).toContain('Customers');
            expect(elements[0].text).toContain('MJ Explorer');
        });

        it('should deep-link open:resource when explorer URL is provided', () => {
            const commands = [
                { type: 'open:resource' as const, label: 'View Customer', resourceType: 'Record' as const, entityName: 'Customers', resourceId: 'abc-123' }
            ];
            const blocks = BuildActionButtons(commands, 'https://explorer.myco.com');
            expect(blocks).toHaveLength(1);
            expect(blocks[0].type).toBe('actions');
            const elements = (blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[];
            expect(elements[0].url).toBe('https://explorer.myco.com/resource/record/Customers/abc-123');
        });

        it('should deep-link dashboard resources', () => {
            const commands = [
                { type: 'open:resource' as const, label: 'Sales Dashboard', resourceType: 'Dashboard' as const, resourceId: 'dash-1' }
            ];
            const blocks = BuildActionButtons(commands, 'https://explorer.myco.com/');
            const elements = ((blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[]);
            expect(elements[0].url).toBe('https://explorer.myco.com/resource/dashboard/dash-1');
        });

        it('should mix URL buttons and resource info when both present', () => {
            const commands = [
                { type: 'open:url' as const, label: 'Docs', url: 'https://docs.example.com' },
                { type: 'open:resource' as const, label: 'View Record', resourceType: 'Record' as const, entityName: 'Orders', resourceId: '456' }
            ];
            const blocks = BuildActionButtons(commands); // no explorer URL
            // Should have actions block (URL button) + context block (resource info)
            expect(blocks).toHaveLength(2);
            expect(blocks[0].type).toBe('actions');
            expect(blocks[1].type).toBe('context');
        });

        it('should limit to 5 commands', () => {
            const commands = Array.from({ length: 8 }, (_, i) => ({
                type: 'open:url' as const,
                label: `Action ${i}`,
                url: `https://example.com/${i}`
            }));
            const blocks = BuildActionButtons(commands);
            const elements = (blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[];
            expect(elements).toHaveLength(5);
        });
    });

    describe('buildNotificationBlocks', () => {
        it('should render notification commands as styled context blocks', () => {
            const commands = [
                { type: 'notification' as const, message: 'Record saved successfully', severity: 'success' as const },
                { type: 'notification' as const, message: 'Cache refreshed', severity: 'info' as const }
            ];
            const blocks = BuildNotificationBlocks(commands);
            expect(blocks).toHaveLength(2);
            expect(blocks[0].type).toBe('context');
            const el0 = ((blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[])[0];
            expect(el0.text).toContain(':white_check_mark:');
            expect(el0.text).toContain('Record saved successfully');
            const el1 = ((blocks[1] as Record<string, unknown>).elements as Record<string, unknown>[])[0];
            expect(el1.text).toContain(':information_source:');
        });

        it('should skip non-notification automatic commands', () => {
            const commands = [
                { type: 'refresh:data' as const, scope: 'entity' as const, entityNames: ['Users'] },
                { type: 'notification' as const, message: 'Done', severity: 'success' as const }
            ];
            const blocks = BuildNotificationBlocks(commands);
            expect(blocks).toHaveLength(1); // only the notification
            const el = ((blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[])[0];
            expect(el.text).toContain('Done');
        });

        it('should return empty array for undefined commands', () => {
            expect(BuildNotificationBlocks(undefined)).toHaveLength(0);
            expect(BuildNotificationBlocks([])).toHaveLength(0);
        });

        it('should use warning and error icons', () => {
            const commands = [
                { type: 'notification' as const, message: 'Low disk space', severity: 'warning' as const },
                { type: 'notification' as const, message: 'Connection failed', severity: 'error' as const }
            ];
            const blocks = BuildNotificationBlocks(commands);
            const el0 = ((blocks[0] as Record<string, unknown>).elements as Record<string, unknown>[])[0];
            expect(el0.text).toContain(':warning:');
            const el1 = ((blocks[1] as Record<string, unknown>).elements as Record<string, unknown>[])[0];
            expect(el1.text).toContain(':x:');
        });
    });

    describe('buildMediaBlocks', () => {
        it('should create image blocks for HTTPS URLs', () => {
            const media = [{ url: 'https://example.com/chart.png', title: 'Chart' }];
            const blocks = BuildMediaBlocks(media);
            expect(blocks).toHaveLength(1);
            expect(blocks[0].type).toBe('image');
            expect(blocks[0].image_url).toBe('https://example.com/chart.png');
        });

        it('should skip non-HTTPS URLs', () => {
            const media = [
                { url: 'http://insecure.com/img.png' },
                { url: 'data:image/png;base64,abc' }
            ];
            const blocks = BuildMediaBlocks(media);
            expect(blocks).toHaveLength(0);
        });
    });

    describe('buildErrorBlocks', () => {
        it('should create a warning-styled section block', () => {
            const blocks = BuildErrorBlocks('Something went wrong');
            expect(blocks).toHaveLength(1);
            expect(blocks[0].type).toBe('section');
            expect(((blocks[0] as Record<string, unknown>).text as Record<string, unknown>).text)
                .toContain('Something went wrong');
        });
    });

    describe('buildMetadataFooter', () => {
        it('should show timing information', () => {
            const result = createMockResult();
            const block = BuildMetadataFooter(result as never);
            expect(block.type).toBe('context');
            const elements = block.elements as Record<string, unknown>[];
            expect((elements[0].text as string)).toContain('4.2s');
        });

        it('should show step count', () => {
            const result = createMockResult();
            const block = BuildMetadataFooter(result as never);
            const elements = block.elements as Record<string, unknown>[];
            expect((elements[0].text as string)).toContain('1 step');
        });

        it('should show token count', () => {
            const result = createMockResult();
            const block = BuildMetadataFooter(result as never);
            const elements = block.elements as Record<string, unknown>[];
            expect((elements[0].text as string)).toContain('1,240 tokens');
        });

        it('should show "Completed" when no timing data available', () => {
            const result = createMockResult({ agentRun: {} });
            const block = BuildMetadataFooter(result as never);
            const elements = block.elements as Record<string, unknown>[];
            expect((elements[0].text as string)).toBe('Completed');
        });
    });

    describe('buildDivider', () => {
        it('should create a divider block', () => {
            const block = BuildDivider();
            expect(block.type).toBe('divider');
        });
    });

    describe('buildRichResponse', () => {
        it('should include agent context header and divider', () => {
            const agent = createMockAgent({ Name: 'Sage' });
            const blocks = BuildRichResponse(null, agent as never, 'Hello!');

            expect(blocks[0].type).toBe('context'); // Agent header
            expect(blocks[1].type).toBe('divider');
        });

        it('should include text content blocks', () => {
            const agent = createMockAgent();
            const blocks = BuildRichResponse(null, agent as never, 'Some response text');

            const sectionBlocks = blocks.filter(b => b.type === 'section');
            expect(sectionBlocks.length).toBeGreaterThan(0);
        });

        it('should include metadata footer when agentRun is present', () => {
            const agent = createMockAgent();
            const result = createMockResult();
            const blocks = BuildRichResponse(result as never, agent as never, 'Response');

            const contextBlocks = blocks.filter(b => b.type === 'context');
            // At least agent header context + metadata footer context
            expect(contextBlocks.length).toBeGreaterThanOrEqual(2);
        });

        it('should enforce 50-block limit', () => {
            const agent = createMockAgent();
            // Create a very long response that would generate many blocks
            const longText = Array.from({ length: 100 }, (_, i) => `# Section ${i}\n\nParagraph ${i} with some content.`).join('\n\n');
            const blocks = BuildRichResponse(null, agent as never, longText);

            expect(blocks.length).toBeLessThanOrEqual(50);
        });

        it('should add truncation notice when blocks exceed limit', () => {
            const agent = createMockAgent();
            const longText = Array.from({ length: 100 }, (_, i) => `# Section ${i}\n\nParagraph ${i}.`).join('\n\n');
            const blocks = BuildRichResponse(null, agent as never, longText);

            if (blocks.length === 50) {
                // Second-to-last block is the truncation notice
                const noticeBlock = blocks[blocks.length - 2];
                expect(noticeBlock.type).toBe('context');
                const elements = noticeBlock.elements as Record<string, unknown>[];
                expect((elements[0].text as string)).toContain('truncated');

                // Last block is the "View Full Response" button
                const buttonBlock = blocks[blocks.length - 1];
                expect(buttonBlock.type).toBe('actions');
                const btnElements = buttonBlock.elements as Record<string, unknown>[];
                expect(btnElements[0].action_id).toBe('mj:view_full:response');
            }
        });

    });

    describe('Explorer artifact link', () => {
        it('should include Explorer link when explorerBaseURL and conversationId are configured', () => {
            const agent = createMockAgent();
            const result = createMockResult({
                agentRun: {
                    ID: 'run-123',
                    StartedAt: new Date('2025-01-01T00:00:00Z'),
                    CompletedAt: new Date('2025-01-01T00:00:04.2Z'),
                    Steps: [{ StepNumber: 1 }],
                    TotalTokensUsed: 1240,
                },
            });
            const blocks = BuildRichResponse(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com',
                conversationId: 'convo-123',
            });

            const explorerLink = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements?.some(e => ((e as Record<string, unknown>).text as string)?.includes('MJ Explorer'));
            });
            expect(explorerLink).toBeDefined();
        });

        it('should NOT include Explorer link when explorerBaseURL is set but no artifactId or conversationId', () => {
            const agent = createMockAgent();
            const result = createMockResult({
                agentRun: {
                    ID: 'run-123',
                    StartedAt: new Date('2025-01-01T00:00:00Z'),
                    CompletedAt: new Date('2025-01-01T00:00:04.2Z'),
                    Steps: [{ StepNumber: 1 }],
                    TotalTokensUsed: 1240,
                },
            });
            const blocks = BuildRichResponse(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com',
            });

            const explorerLink = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements?.some(e => ((e as Record<string, unknown>).text as string)?.includes('MJ Explorer'));
            });
            expect(explorerLink).toBeUndefined();
        });

        it('should NOT include Explorer link when explorerBaseURL is not configured', () => {
            const agent = createMockAgent();
            const result = createMockResult({
                agentRun: {
                    ID: 'run-789',
                    StartedAt: new Date('2025-01-01T00:00:00Z'),
                    CompletedAt: new Date('2025-01-01T00:00:04.2Z'),
                    Steps: [{ StepNumber: 1 }],
                    TotalTokensUsed: 1240,
                },
            });
            const blocks = BuildRichResponse(result as never, agent as never, 'Response');

            const explorerLink = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements?.some(e => ((e as Record<string, unknown>).text as string)?.includes('MJ Explorer'));
            });
            expect(explorerLink).toBeUndefined();
        });

        it('should show both conversation and artifact links when both IDs are provided', () => {
            const agent = createMockAgent();
            const result = createMockResult({
                agentRun: {
                    ID: 'run-456',
                    StartedAt: new Date('2025-01-01T00:00:00Z'),
                    CompletedAt: new Date('2025-01-01T00:00:04.2Z'),
                    Steps: [{ StepNumber: 1 }],
                    TotalTokensUsed: 1240,
                },
            });
            const blocks = BuildRichResponse(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com',
                artifactId: 'artifact-abc-123',
                conversationId: 'convo-456',
            });

            const explorerLink = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements?.some(e => ((e as Record<string, unknown>).text as string)?.includes('MJ Explorer'));
            });
            expect(explorerLink).toBeDefined();
            const elements = (explorerLink as Record<string, unknown>).elements as Record<string, unknown>[];
            expect(elements).toHaveLength(2);
            const convoText = (elements[0] as Record<string, unknown>).text as string;
            const artifactText = (elements[1] as Record<string, unknown>).text as string;
            expect(convoText).toContain('Open conversation');
            expect(convoText).toContain('/app/Chat/Conversations?conversationId=convo-456');
            expect(artifactText).toContain('View full artifact');
            expect(artifactText).toContain('/resource/artifact/artifact-abc-123');
        });

        it('should link to conversation when conversationId provided but no artifactId', () => {
            const agent = createMockAgent();
            const result = createMockResult({
                agentRun: {
                    ID: 'run-456',
                    StartedAt: new Date('2025-01-01T00:00:00Z'),
                    CompletedAt: new Date('2025-01-01T00:00:04.2Z'),
                    Steps: [{ StepNumber: 1 }],
                    TotalTokensUsed: 1240,
                },
            });
            const blocks = BuildRichResponse(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com',
                conversationId: 'convo-789',
            });

            const explorerLink = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements?.some(e => ((e as Record<string, unknown>).text as string)?.includes('MJ Explorer'));
            });
            expect(explorerLink).toBeDefined();
            const elements = (explorerLink as Record<string, unknown>).elements as Record<string, unknown>[];
            const text = (elements[0] as Record<string, unknown>).text as string;
            expect(text).toContain('/app/Chat/Conversations?conversationId=convo-789');
            expect(text).toContain('Open conversation');
            expect(text).not.toContain('/resource/artifact/');
        });

        it('should NOT include Explorer link when agentRun has no ID', () => {
            const agent = createMockAgent();
            const result = createMockResult(); // default mock has no ID
            const blocks = BuildRichResponse(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com'
            });

            const explorerLink = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements?.some(e => ((e as Record<string, unknown>).text as string)?.includes('MJ Explorer'));
            });
            expect(explorerLink).toBeUndefined();
        });
    });

    // ─── Phase 5a: New test coverage ─────────────────────────────────────────

    describe('buildResponseForm', () => {
        it('should render form title and description', () => {
            const form = {
                title: 'Campaign Settings',
                description: 'Configure your campaign',
                submitLabel: 'Launch',
                questions: [
                    { id: 'name', label: 'Name', required: true, type: { type: 'text' as const } }
                ]
            };
            const blocks = BuildResponseForm(form as never);

            const titleBlock = blocks.find(b =>
                b.type === 'section' &&
                ((b as Record<string, unknown>).text as Record<string, unknown>)?.text === '*Campaign Settings*'
            );
            expect(titleBlock).toBeDefined();

            const descBlock = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements.some(e => (e as Record<string, unknown>).text === 'Configure your campaign');
            });
            expect(descBlock).toBeDefined();
        });

        it('should show field names summary', () => {
            const form = {
                questions: [
                    { id: 'q1', label: 'First Name', required: true, type: { type: 'text' as const } },
                    { id: 'q2', label: 'Email', required: false, type: { type: 'email' as const } }
                ]
            };
            const blocks = BuildResponseForm(form as never);

            const fieldsBlock = blocks.find(b => {
                if (b.type !== 'context') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements.some(e => ((e as Record<string, unknown>).text as string)?.includes('First Name'));
            });
            expect(fieldsBlock).toBeDefined();
        });

        it('should include green submit button', () => {
            const form = {
                submitLabel: 'Submit',
                questions: [
                    { id: 'q1', label: 'Name', required: true, type: { type: 'text' as const } }
                ]
            };
            const blocks = BuildResponseForm(form as never);

            const actionsBlock = blocks.find(b => b.type === 'actions');
            expect(actionsBlock).toBeDefined();
            const elements = (actionsBlock as Record<string, unknown>).elements as Record<string, unknown>[];
            expect(elements[0].style).toBe('primary');
            expect(elements[0].action_id).toBe('mj:form_modal:open');
        });

        it('should set value to "too_large" when form JSON exceeds 2KB', () => {
            const questions = Array.from({ length: 50 }, (_, i) => ({
                id: `q${i}`,
                label: `Question ${i} with a very long label text that takes up space`.repeat(2),
                required: true,
                type: { type: 'text' as const }
            }));
            const form = { questions };
            const blocks = BuildResponseForm(form as never);

            const actionsBlock = blocks.find(b => b.type === 'actions');
            const elements = (actionsBlock as Record<string, unknown>).elements as Record<string, unknown>[];
            expect(elements[0].value).toBe('too_large');
        });
    });

    describe('buildFormModal', () => {
        it('should create a modal with text input for text questions', () => {
            const form = {
                title: 'Test Form',
                submitLabel: 'Go',
                questions: [
                    { id: 'name', label: 'Your Name', required: true, type: { type: 'text' as const } }
                ]
            };
            const modal = BuildFormModal(form as never);

            expect(modal.type).toBe('modal');
            expect((modal.title as Record<string, unknown>).text).toBe('Test Form');
            expect((modal.submit as Record<string, unknown>).text).toBe('Go');

            const modalBlocks = modal.blocks as Record<string, unknown>[];
            expect(modalBlocks).toHaveLength(1);
            const element = (modalBlocks[0] as Record<string, unknown>).element as Record<string, unknown>;
            expect(element.type).toBe('plain_text_input');
        });

        it('should create textarea for textarea questions', () => {
            const form = {
                questions: [
                    { id: 'bio', label: 'Bio', required: false, type: { type: 'textarea' as const } }
                ]
            };
            const modal = BuildFormModal(form as never);
            const modalBlocks = modal.blocks as Record<string, unknown>[];
            const element = (modalBlocks[0] as Record<string, unknown>).element as Record<string, unknown>;
            expect(element.type).toBe('plain_text_input');
            expect(element.multiline).toBe(true);
        });

        it('should create number_input for number questions', () => {
            const form = {
                questions: [
                    { id: 'age', label: 'Age', required: true, type: { type: 'number' as const, min: 0, max: 120 } }
                ]
            };
            const modal = BuildFormModal(form as never);
            const modalBlocks = modal.blocks as Record<string, unknown>[];
            const element = (modalBlocks[0] as Record<string, unknown>).element as Record<string, unknown>;
            expect(element.type).toBe('number_input');
            expect(element.min_value).toBe('0');
            expect(element.max_value).toBe('120');
        });

        it('should create datepicker for date questions', () => {
            const form = {
                questions: [
                    { id: 'dob', label: 'Date of Birth', required: false, type: { type: 'date' as const } }
                ]
            };
            const modal = BuildFormModal(form as never);
            const modalBlocks = modal.blocks as Record<string, unknown>[];
            const element = (modalBlocks[0] as Record<string, unknown>).element as Record<string, unknown>;
            expect(element.type).toBe('datepicker');
        });

        it('should create radio_buttons for radio questions', () => {
            const form = {
                questions: [
                    {
                        id: 'color', label: 'Favorite Color', required: true,
                        type: { type: 'radio' as const, options: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }] }
                    }
                ]
            };
            const modal = BuildFormModal(form as never);
            const modalBlocks = modal.blocks as Record<string, unknown>[];
            const element = (modalBlocks[0] as Record<string, unknown>).element as Record<string, unknown>;
            expect(element.type).toBe('radio_buttons');
            expect((element.options as Record<string, unknown>[]).length).toBe(2);
        });

        it('should create static_select for dropdown questions', () => {
            const form = {
                questions: [
                    {
                        id: 'size', label: 'Size', required: true,
                        type: { type: 'dropdown' as const, options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }] }
                    }
                ]
            };
            const modal = BuildFormModal(form as never);
            const modalBlocks = modal.blocks as Record<string, unknown>[];
            const element = (modalBlocks[0] as Record<string, unknown>).element as Record<string, unknown>;
            expect(element.type).toBe('static_select');
        });

        it('should create checkboxes for checkbox questions', () => {
            const form = {
                questions: [
                    {
                        id: 'toppings', label: 'Toppings', required: false,
                        type: { type: 'checkbox' as const, options: [{ value: 'cheese', label: 'Cheese' }, { value: 'pepperoni', label: 'Pepperoni' }] }
                    }
                ]
            };
            const modal = BuildFormModal(form as never);
            const modalBlocks = modal.blocks as Record<string, unknown>[];
            const element = (modalBlocks[0] as Record<string, unknown>).element as Record<string, unknown>;
            expect(element.type).toBe('checkboxes');
        });

        it('should mark required fields as non-optional', () => {
            const form = {
                questions: [
                    { id: 'req', label: 'Required', required: true, type: { type: 'text' as const } },
                    { id: 'opt', label: 'Optional', required: false, type: { type: 'text' as const } }
                ]
            };
            const modal = BuildFormModal(form as never);
            const modalBlocks = modal.blocks as Record<string, unknown>[];
            expect((modalBlocks[0] as Record<string, unknown>).optional).toBe(false);
            expect((modalBlocks[1] as Record<string, unknown>).optional).toBe(true);
        });

        it('should truncate long titles to 24 chars', () => {
            const form = {
                title: 'This Is A Very Long Modal Title That Exceeds Limit',
                questions: [
                    { id: 'q', label: 'Q', required: false, type: { type: 'text' as const } }
                ]
            };
            const modal = BuildFormModal(form as never);
            expect(((modal.title as Record<string, unknown>).text as string).length).toBeLessThanOrEqual(24);
        });
    });

    describe('enforceBlockLimit byte-size enforcement', () => {
        it('should pass through blocks under both count and byte limits', () => {
            const agent = createMockAgent();
            const blocks = BuildRichResponse(null, agent as never, 'Short response');
            expect(blocks.length).toBeLessThan(50);
            // No truncation notice
            const hasNotice = blocks.some(b =>
                b.type === 'context' &&
                JSON.stringify(b).includes('truncated')
            );
            expect(hasNotice).toBe(false);
        });

        it('should enforce byte limit when blocks are few but large', () => {
            const agent = createMockAgent();
            // Generate 30 blocks with 2500 chars each = ~75KB JSON, under 50 blocks but over 38KB
            const longSections = Array.from({ length: 30 }, (_, i) =>
                `# Section ${i}\n\n${'A'.repeat(2500)}`
            ).join('\n\n');
            const blocks = BuildRichResponse(null, agent as never, longSections);

            // Should be truncated (byte enforcement)
            const payloadSize = JSON.stringify(blocks).length;
            // Payload should be under ~40KB (38K + notice/button overhead)
            expect(payloadSize).toBeLessThan(42_000);
        });

        it('should store full text for "View Full" modal retrieval', () => {
            const agent = createMockAgent();
            const longText = Array.from({ length: 100 }, (_, i) => `# Section ${i}\n\nParagraph ${i}.`).join('\n\n');
            const blocks = BuildRichResponse(null, agent as never, longText);

            // Find the "View Full" button
            const actionsBlock = blocks.find(b => {
                if (b.type !== 'actions') return false;
                const elements = (b as Record<string, unknown>).elements as Record<string, unknown>[];
                return elements.some(e => (e as Record<string, unknown>).action_id === 'mj:view_full:response');
            });

            if (actionsBlock) {
                const elements = (actionsBlock as Record<string, unknown>).elements as Record<string, unknown>[];
                const button = elements.find(e => (e as Record<string, unknown>).action_id === 'mj:view_full:response') as Record<string, unknown>;
                const storeKey = button.value as string;
                expect(storeKey).toBeDefined();
                expect(storeKey).not.toBe('no_stored_text');

                // Retrieve stored text
                const retrieved = GetFullResponseText(storeKey);
                expect(retrieved).toBe(longText);
            }
        });
    });


    describe('label-less commands', () => {
        // `label` is required on OpenURLCommand but the value is model-authored JSON. A throw in
        // the builder propagates out of HandleMessage, which has no try/catch — the agent runs to
        // completion and the user sees nothing at all, not even an error.
        it('does not throw when an open:url command has no label', () => {
            const cmds = [{ type: 'open:url', url: 'data:application/pdf;base64,QQ==' }];
            expect(() => BuildActionButtons(cmds as never)).not.toThrow();
        });

        it('names the file anyway', () => {
            const cmds = [{ type: 'open:url', url: 'data:application/pdf;base64,QQ==' }];
            const blocks = BuildActionButtons(cmds as never);
            expect(JSON.stringify(blocks)).toContain('Generated file');
        });
    });

    describe('modal placeholder limits', () => {
        // Slack rejects the whole views.open call with invalid_arguments when a placeholder
        // exceeds 150 characters, so the modal never opens and the button looks dead — the only
        // clue is a server-side log line. A question label is free text and easily longer.
        const LIMIT = 150;

        function placeholdersOf(modal: Record<string, unknown>): string[] {
            const blocks = (modal.blocks ?? []) as Record<string, unknown>[];
            return blocks
                .map((b) => (b.element as Record<string, unknown> | undefined)?.['placeholder'] as Record<string, unknown> | undefined)
                .filter((p): p is Record<string, unknown> => !!p)
                .map((p) => p['text'] as string);
        }

        // Regression: the surrogate-safe rewrite measured with UTF-16 `.length` but sliced by
        // CODE POINT, so 24 code points of emoji became 48 units — over the limit the cap exists
        // to enforce, reintroducing the very views.open failure it was written to prevent.
        it('respects the limit in UTF-16 units, not code points', () => {
            const form = {
                title: 'Emoji form',
                questions: [{ id: 'q1', label: '\u{1F44D}'.repeat(200), type: { type: 'unknown_kind' } }],
            };
            for (const p of placeholdersOf(BuildFormModal(form as never))) {
                expect(p.length).toBeLessThanOrEqual(LIMIT);
            }
        });

        it('never leaves half a surrogate pair at the cut', () => {
            const form = {
                title: 'Emoji form',
                questions: [{ id: 'q1', label: '\u{1F44D}'.repeat(200), type: { type: 'unknown_kind' } }],
            };
            for (const p of placeholdersOf(BuildFormModal(form as never))) {
                expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(p)).toBe(false);
            }
        });

        it('truncates a long question label in the generated placeholder', () => {
            const form = {
                title: 'Long form',
                questions: [{ id: 'q1', label: 'x'.repeat(400), type: { type: 'unknown_kind' } }],
            };
            const placeholders = placeholdersOf(BuildFormModal(form as never));
            expect(placeholders.length).toBeGreaterThan(0);
            for (const text of placeholders) {
                expect(text.length).toBeLessThanOrEqual(LIMIT);
            }
        });

        it('truncates an explicitly supplied long placeholder', () => {
            const form = {
                title: 'Long form',
                questions: [{ id: 'q1', label: 'Notes', type: { type: 'text', placeholder: 'y'.repeat(400) } }],
            };
            for (const text of placeholdersOf(BuildFormModal(form as never))) {
                expect(text.length).toBeLessThanOrEqual(LIMIT);
            }
        });

        it('leaves a short placeholder untouched', () => {
            const form = {
                title: 'Short form',
                questions: [{ id: 'q1', label: 'Topic', type: { type: 'unknown_kind' } }],
            };
            expect(placeholdersOf(BuildFormModal(form as never))).toContain('Enter Topic');
        });
    });

    describe('URL safety in block elements', () => {
        const DATA_URI = 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,' + 'UEsDB'.repeat(2000);

        it('renders a public https resource link as a real button', () => {
            const blocks = BuildActionButtons(
                [{ type: 'open:resource', label: 'Open Report', resourceType: 'Report', resourceId: 'r-1' } as never],
                'https://explorer.example.com'
            );
            expect(blocks[0].type).toBe('actions');
            const el = (blocks[0].elements as Record<string, unknown>[])[0];
            expect(el.url).toBe('https://explorer.example.com/resource/report/r-1');
        });

        it('degrades a localhost resource link to mrkdwn instead of failing the message', () => {
            // Slack rejects the WHOLE message (invalid_blocks) when a button url is not public,
            // so a localhost ExplorerBaseURL used to mean the reply never posted at all.
            const blocks = BuildActionButtons(
                [{ type: 'open:resource', label: 'Open Report', resourceType: 'Report', resourceId: 'r-1' } as never],
                'http://localhost:4201'
            );
            expect(blocks.every((b) => b.type !== 'actions')).toBe(true);
            const text = ((blocks[0].elements as Record<string, unknown>[])[0].text as string);
            expect(text).toContain('http://localhost:4201/resource/report/r-1');
        });

        it('never emits an unopenable data: URI, and does not dump it as text', () => {
            const blocks = BuildActionButtons(
                [{ type: 'open:url', label: 'Download Document', url: DATA_URI } as never],
                'https://explorer.example.com'
            );
            const serialized = JSON.stringify(blocks);
            expect(serialized).not.toContain('data:application');
            expect(serialized).not.toContain('UEsDB');
            expect(serialized).toContain('Download Document');
            // The whole block set stays far under Slack's message limit.
            expect(serialized.length).toBeLessThan(500);
        });

        it('keeps an ordinary https open:url as a button', () => {
            const blocks = BuildActionButtons(
                [{ type: 'open:url', label: 'Docs', url: 'https://example.com/docs' } as never],
                undefined
            );
            expect(blocks[0].type).toBe('actions');
        });

        it('artifact card: a localhost URL becomes a link, a public one stays a button', () => {
            const local = BuildArtifactCard({ Title: 'T', URL: 'http://localhost:4201/x' } as never);
            expect(local.every((b) => b.type !== 'actions')).toBe(true);
            const pub = BuildArtifactCard({ Title: 'T', URL: 'https://example.com/x' } as never);
            expect(pub.some((b) => b.type === 'actions')).toBe(true);
        });
    });

});

describe('BuildActionButtons — compose:email', () => {
    // A mailto: URL fails isOpenableURI (http/https only), so a button built from one is dropped.
    // Without an explicit branch the command renders as NOTHING AT ALL — these assertions are what
    // stop that regressing back to silence.
    const cmd = (over: Partial<ComposeEmailCommand> = {}): ComposeEmailCommand => ({
        type: 'compose:email',
        label: 'Open draft in Mail',
        to: ['bob@example.com'],
        subject: 'Membership renewal',
        ...over,
    });

    it('renders a context note rather than nothing — the label and the route back to Explorer', () => {
        const blocks = BuildActionButtons([cmd()]);
        expect(blocks.length).toBeGreaterThan(0);
        const text = JSON.stringify(blocks);
        expect(text).toContain('Open draft in Mail');
        expect(text).toContain('MJ Explorer');
    });

    // A Slack channel is a shared, retained, exportable surface. What is safe to show the person
    // who will send the mail (Explorer puts the recipients beside the button) is not safe to show
    // every participant — so the fallback carries neither the recipient nor the subject.
    it('discloses neither the recipient nor the subject on the channel', () => {
        const blocks = BuildActionButtons([cmd({ to: ['private.person@example.com'], subject: 'Confidential: settlement terms' })]);
        const text = JSON.stringify(blocks);
        expect(text).not.toContain('private.person@example.com');
        expect(text).not.toContain('settlement');
        expect(text).toContain('MJ Explorer');  // …but the reader still has a route to the draft
    });

    it('never emits a button carrying a mailto: URL', () => {
        const blocks = BuildActionButtons([cmd()]);
        expect(JSON.stringify(blocks)).not.toContain('mailto:');
        const actions = blocks.filter((b) => (b as { type?: string }).type === 'actions');
        expect(actions).toHaveLength(0);
    });

    it('still names the draft when no recipient is known', () => {
        const blocks = BuildActionButtons([cmd({ to: undefined })]);
        expect(JSON.stringify(blocks)).toContain('Open draft in Mail');
    });

    // The whole note is one italic span. A nested `_..._` around the subject closed the outer
    // italic early (Slack pairs underscores left-to-right), leaving trailing underscores literal.
    it('does not nest italics inside the note', () => {
        const text = String((BuildActionButtons([cmd()])[0] as { elements: { text: string }[] }).elements[0].text);
        expect(text.startsWith('✉️ _')).toBe(true);
        expect(text.endsWith('_')).toBe(true);
        // exactly the opening and closing pair, no nested ones
        expect((text.match(/_/g) ?? []).length).toBe(2);
    });
});

describe('artifact links', () => {
    it('has no button that opens the artifact when the reply already links to it', () => {
        const blocks = BuildRichResponse(
            createMockResult({ actionableCommands: [{ type: 'open:resource' as const, label: 'Open Markdown Document', resourceType: 'Record' as const, entityName: 'MJ: Artifacts', resourceId: '6A6C3995-8B3A-47E8-9C69-6AE98733E544' }] }) as never,
            createMockAgent() as never,
            'Created the Markdown document.',
            { explorerBaseURL: 'https://explorer.example.com', artifactId: '6a6c3995-8b3a-47e8-9c69-6ae98733e544' }
        );

        const text = JSON.stringify(blocks);
        expect(text).not.toContain('Open Markdown Document');
        expect(text).toContain('<https://explorer.example.com/resource/artifact/6a6c3995-8b3a-47e8-9c69-6ae98733e544|View full artifact in MJ Explorer>');
    });
});

describe('report summary', () => {
    // A report runs as a live component in Explorer, so the reply names it and links to it there.
    it('shows the report title and description and an "Open report" link', () => {
        const blocks = BuildRichResponse(
            createMockResult() as never,
            createMockAgent() as never,
            'Here is your report.',
            {
                explorerBaseURL: 'https://explorer.example.com',
                artifactId: 'art-1',
                report: { Title: 'Sales <by> Region', Description: 'Revenue per region this quarter.' },
            }
        );

        const text = JSON.stringify(blocks);
        expect(text).toContain('Sales &lt;by&gt; Region');
        expect(text).toContain('Revenue per region this quarter.');
        expect(text).toContain('<https://explorer.example.com/resource/artifact/art-1|Open report in MJ Explorer>');
    });
});

describe('data preview', () => {
    type Block = Record<string, unknown>;
    type Cell = { type: string; text: string };

    function dataPreview(overrides: Partial<DataPreview> = {}): DataPreview {
        return {
            Kind: 'data',
            Title: 'Actions with more than 7 parameters',
            TotalRowCount: 361,
            SQL: 'SELECT Name FROM __mj.vwActions',
            Columns: ['Action', 'Parameters'],
            Rows: Array.from({ length: 25 }, (_, i) => [`Action ${i + 1}`, String(40 - i)]),
            MoreTableCount: 0,
            ...overrides,
        };
    }

    function buildBlocks(preview: ArtifactPreview): Block[] {
        return BuildRichResponse(
            createMockResult() as never,
            createMockAgent() as never,
            'Identified 361 actions that have more than 7 parameters.',
            { explorerBaseURL: 'https://explorer.example.com', artifactId: 'art-1', preview }
        );
    }

    it('shows the title, the row count, the first 25 rows in a table block and the SQL in a code block', () => {
        const blocks = buildBlocks(dataPreview());

        const table = blocks.find((b) => b.type === 'table');
        const rows = table?.rows as Cell[][];
        expect(rows).toHaveLength(26);
        expect(rows[0]).toEqual([{ type: 'raw_text', text: 'Action' }, { type: 'raw_text', text: 'Parameters' }]);
        expect(rows[1]).toEqual([{ type: 'raw_text', text: 'Action 1' }, { type: 'raw_text', text: '40' }]);
        const text = JSON.stringify(blocks);
        expect(text).toContain('Actions with more than 7 parameters');
        expect(text).toContain('First 25 of 361 rows');
        expect(text).toContain('```\\nSELECT Name FROM __mj.vwActions\\n```');
        expect(text).toContain('https://explorer.example.com/resource/artifact/art-1');
    });

    it('keeps the table within the 10,000 characters Slack allows in one message', () => {
        const wideValue = 'v'.repeat(100);
        const blocks = buildBlocks(dataPreview({
            Columns: Array.from({ length: 8 }, (_, i) => `Column ${i + 1}`),
            Rows: Array.from({ length: 25 }, () => Array.from({ length: 8 }, () => wideValue)),
        }));

        const rows = blocks.find((b) => b.type === 'table')?.rows as Cell[][];
        const characters = rows.flat().reduce((sum, cell) => sum + cell.text.length, 0);
        expect(characters).toBeLessThanOrEqual(10_000);
        const shown = rows.length - 1;
        expect(shown).toBeGreaterThan(0);
        expect(shown).toBeLessThan(25);
        expect(JSON.stringify(blocks)).toContain(`First ${shown} of 361 rows`);
    });

    it('names the tables of a spreadsheet "sheets" in the note', () => {
        const sheets = JSON.stringify(buildBlocks(dataPreview({ MoreTableCount: 2, TableNoun: 'sheet' })));
        const tables = JSON.stringify(buildBlocks(dataPreview({ MoreTableCount: 1 })));

        expect(sheets).toContain('2 more sheets not shown.');
        expect(tables).toContain('1 more table not shown.');
    });

    /** The text of every section and context element, in order. */
    function texts(blocks: Block[]): string[] {
        return blocks.flatMap((block) => {
            if (block.type === 'section') return [(block.text as { text: string }).text];
            if (block.type === 'context') return (block.elements as Array<{ text: string }>).map((element) => element.text);
            return [];
        });
    }

    describe('text previews', () => {
        it('shows code in a code block with Slack control characters escaped, and the note', () => {
            const blocks = buildBlocks({
                Kind: 'text', Title: 'Active users query', Format: 'code', Language: 'SQL',
                Text: 'SELECT Name FROM Users WHERE Age > 30', Note: 'First 20 of 140 lines.',
            });

            expect(texts(blocks)).toEqual(expect.arrayContaining([
                ':computer: *Active users query*',
                '```\nSELECT Name FROM Users WHERE Age &gt; 30\n```',
                'First 20 of 140 lines.',
            ]));
        });

        it('keeps long code within the 3,000 characters of a section', () => {
            const blocks = buildBlocks({ Kind: 'text', Title: 'Big file', Format: 'code', Language: null, Text: 'x'.repeat(5_000), Note: null });

            const code = texts(blocks).find((text) => text.startsWith('```'));
            expect(code?.length).toBeLessThanOrEqual(3_000);
        });

        it('shows a Markdown document as formatted blocks, at most 10 of them', () => {
            const markdown = Array.from({ length: 30 }, (_, i) => `## Part ${i + 1}\n\nText **${i + 1}**`).join('\n\n');
            const blocks = buildBlocks({ Kind: 'text', Title: 'Handbook', Format: 'markdown', Language: null, Text: markdown, Note: null });

            const all = JSON.stringify(blocks);
            expect(all).toContain(':page_facing_up: *Handbook*');
            expect(all).toContain('Part 1');
            expect(all).toContain('Text *1*');
            expect(all).not.toContain('Part 30');
        });

        it('shows plain text as plain_text, so Slack does not format it', () => {
            const blocks = buildBlocks({ Kind: 'text', Title: 'Notes', Format: 'plain', Language: null, Text: 'Use *stars* & <tags>', Note: null });

            const plain = blocks.find((block) => block.type === 'section' && (block.text as { type: string }).type === 'plain_text');
            expect(plain?.text).toEqual({ type: 'plain_text', text: 'Use *stars* & <tags>', emoji: false });
        });
    });

    describe('summary and picture previews', () => {
        it('shows the title and facts, the items as a list, and the note', () => {
            const blocks = buildBlocks({
                Kind: 'summary', Title: 'Board deck', Facts: ['12 slides', '2 MB'],
                Items: ['Welcome', 'Q3 <results>'], Note: '10 more slides.',
            });

            expect(texts(blocks)).toEqual(expect.arrayContaining([
                ':paperclip: *Board deck*\n12 slides · 2 MB',
                '• Welcome\n• Q3 &lt;results&gt;',
                '10 more slides.',
            ]));
        });

        it('shows a picture preview as its title and facts, without the picture data', () => {
            const blocks = buildBlocks({
                Kind: 'picture', Title: 'Logo', Facts: ['PNG image', '240 KB'],
                Picture: { Format: 'image', MimeType: 'image/png', Data: 'iVBORw0KGgo=' },
            });

            expect(texts(blocks)).toContain(':frame_with_picture: *Logo*\nPNG image · 240 KB');
            expect(JSON.stringify(blocks)).not.toContain('iVBORw0KGgo=');
        });
    });
});
