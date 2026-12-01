/**
 * Unit tests for teams-card-builder.ts — rich Adaptive Card response builder.
 */
import type { ComposeEmailCommand } from '@memberjunction/ai-core-plus';
import { describe, it, expect } from 'vitest';
import {
    BuildRichAdaptiveCard,
    BuildAgentHeader,
    BuildTextBody,
    BuildArtifactCard,
    BuildActionButtons,
    BuildExplorerLink,
    BuildMetadataFooter,
    BuildErrorCard,
    BuildResponseFormElements,
    BuildUnopenableResourceNotes,
} from '../teams/teams-card-builder.js';
import type { DataPreview } from '../base/types.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function createMockAgent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        Name: 'Test Agent',
        LogoURL: null,
        ...overrides,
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
        ...overrides,
    };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('teams-card-builder', () => {
    describe('buildAgentHeader', () => {
        it('should create a ColumnSet with agent name', () => {
            const agent = createMockAgent({ Name: 'Sage' });
            const header = BuildAgentHeader(agent as never);

            expect(header.type).toBe('ColumnSet');
            const columns = header.columns as Record<string, unknown>[];
            expect(columns.length).toBeGreaterThan(0);

            // Find the name column
            const nameCol = columns.find(c => {
                const items = (c as Record<string, unknown>).items as Record<string, unknown>[];
                return items?.some(i => (i as Record<string, unknown>).text === '**Sage**');
            });
            expect(nameCol).toBeDefined();
        });

        it('should include Image column when LogoURL is HTTPS', () => {
            const agent = createMockAgent({
                Name: 'Research Agent',
                LogoURL: 'https://example.com/avatar.png',
            });
            const header = BuildAgentHeader(agent as never);
            const columns = header.columns as Record<string, unknown>[];

            const imageCol = columns.find(c => {
                const items = (c as Record<string, unknown>).items as Record<string, unknown>[];
                return items?.some(i => (i as Record<string, unknown>).type === 'Image');
            });
            expect(imageCol).toBeDefined();
            const imageItem = ((imageCol as Record<string, unknown>).items as Record<string, unknown>[])[0];
            expect(imageItem.url).toBe('https://example.com/avatar.png');
        });

        it('should NOT include Image for non-HTTPS URLs', () => {
            const agent = createMockAgent({ LogoURL: 'http://insecure.com/avatar.png' });
            const header = BuildAgentHeader(agent as never);
            const columns = header.columns as Record<string, unknown>[];

            const imageCol = columns.find(c => {
                const items = (c as Record<string, unknown>).items as Record<string, unknown>[];
                return items?.some(i => (i as Record<string, unknown>).type === 'Image');
            });
            expect(imageCol).toBeUndefined();
        });

        it('should NOT include Image for data URIs', () => {
            const agent = createMockAgent({ LogoURL: 'data:image/png;base64,abc123' });
            const header = BuildAgentHeader(agent as never);
            const columns = header.columns as Record<string, unknown>[];
            expect(columns).toHaveLength(1); // Only name column
        });

        it('should handle null Name gracefully', () => {
            const agent = createMockAgent({ Name: null });
            const header = BuildAgentHeader(agent as never);
            const columns = header.columns as Record<string, unknown>[];
            const nameCol = columns.find(c => {
                const items = (c as Record<string, unknown>).items as Record<string, unknown>[];
                return items?.some(i => (i as Record<string, unknown>).text === '**Agent**');
            });
            expect(nameCol).toBeDefined();
        });
    });

    describe('buildTextBody', () => {
        it('should convert markdown to TextBlock elements', () => {
            const elements = BuildTextBody('Hello **world**');
            expect(elements.length).toBeGreaterThan(0);
            expect(elements[0].type).toBe('TextBlock');
        });

        it('should handle headers', () => {
            const elements = BuildTextBody('# My Title\n\nSome text');
            const headerEl = elements.find(e =>
                (e as Record<string, unknown>).size === 'Large' &&
                (e as Record<string, unknown>).weight === 'Bolder'
            );
            expect(headerEl).toBeDefined();
            expect((headerEl as Record<string, unknown>).text).toBe('My Title');
        });

        it('should handle code blocks with Monospace font', () => {
            const elements = BuildTextBody('```js\nconsole.log("hi")\n```');
            const codeEl = elements.find(e => (e as Record<string, unknown>).fontType === 'Monospace');
            expect(codeEl).toBeDefined();
        });

        it('should handle empty text', () => {
            const elements = BuildTextBody('');
            expect(elements.length).toBeGreaterThan(0);
            expect(elements[0].text).toBe('(empty response)');
        });
    });

    describe('buildArtifactCard', () => {
        it('should create a Container with explorer link', () => {
            const container = BuildArtifactCard('artifact-123', 'https://explorer.example.com');
            expect(container.type).toBe('Container');
            expect(container.style).toBe('emphasis');

            const selectAction = container.selectAction as Record<string, unknown>;
            expect(selectAction.type).toBe('Action.OpenUrl');
            expect(selectAction.url).toBe('https://explorer.example.com/resource/artifact/artifact-123');
        });

        it('should strip trailing slashes from explorer URL', () => {
            const container = BuildArtifactCard('art-1', 'https://explorer.example.com/');
            const selectAction = container.selectAction as Record<string, unknown>;
            expect(selectAction.url).toBe('https://explorer.example.com/resource/artifact/art-1');
        });
    });

    describe('BuildActionButtons', () => {
        it('should create Action.OpenUrl for open:url commands', () => {
            const commands = [
                { type: 'open:url' as const, label: 'Visit', url: 'https://example.com' },
            ];
            const actions = BuildActionButtons(commands);
            expect(actions).toHaveLength(1);
            expect(actions[0].type).toBe('Action.OpenUrl');
            expect(actions[0].url).toBe('https://example.com');
            expect(actions[0].title).toBe('Visit');
        });

        it('should deep-link open:resource when explorer URL is provided', () => {
            const commands = [
                { type: 'open:resource' as const, label: 'View Customer', resourceType: 'Record' as const, entityName: 'Customers', resourceId: 'abc-123' },
            ];
            const actions = BuildActionButtons(commands, 'https://explorer.myco.com');
            expect(actions).toHaveLength(1);
            expect(actions[0].url).toBe('https://explorer.myco.com/resource/record/Customers/abc-123');
        });

        it('should deep-link dashboard resources', () => {
            const commands = [
                { type: 'open:resource' as const, label: 'Sales Dashboard', resourceType: 'Dashboard' as const, resourceId: 'dash-1' },
            ];
            const actions = BuildActionButtons(commands, 'https://explorer.myco.com/');
            expect(actions[0].url).toBe('https://explorer.myco.com/resource/dashboard/dash-1');
        });

        it('should skip open:resource when no explorer URL', () => {
            const commands = [
                { type: 'open:resource' as const, label: 'View Record', resourceType: 'Record' as const, entityName: 'Orders', resourceId: '456' },
            ];
            const actions = BuildActionButtons(commands);
            expect(actions).toHaveLength(0);
        });

        it('should limit to 5 commands', () => {
            const commands = Array.from({ length: 8 }, (_, i) => ({
                type: 'open:url' as const,
                label: `Action ${i}`,
                url: `https://example.com/${i}`,
            }));
            const actions = BuildActionButtons(commands);
            expect(actions).toHaveLength(5);
        });
    });

    describe('buildExplorerLink', () => {
        it('should return artifact link when artifactId is provided', () => {
            const action = BuildExplorerLink('https://explorer.example.com', 'art-1');
            expect(action).not.toBeNull();
            expect(action!.type).toBe('Action.OpenUrl');
            expect(action!.url).toBe('https://explorer.example.com/resource/artifact/art-1');
            expect(action!.title).toBe('View in MJ Explorer');
        });

        it('should return conversation link when only conversationId is provided', () => {
            const action = BuildExplorerLink('https://explorer.example.com', undefined, 'convo-1');
            expect(action).not.toBeNull();
            expect(action!.url).toContain('/app/Chat/Conversations?conversationId=convo-1');
            expect(action!.title).toBe('Open in MJ Explorer');
        });

        it('should prefer artifact link over conversation link', () => {
            const action = BuildExplorerLink('https://explorer.example.com', 'art-1', 'convo-1');
            expect(action!.url).toContain('/resource/artifact/art-1');
        });

        it('should return null when no explorer URL', () => {
            expect(BuildExplorerLink(undefined, 'art-1')).toBeNull();
        });

        it('should return null when neither artifact nor conversation ID', () => {
            expect(BuildExplorerLink('https://explorer.example.com')).toBeNull();
        });
    });

    describe('buildMetadataFooter', () => {
        it('should show timing information', () => {
            const result = createMockResult();
            const footer = BuildMetadataFooter(result as never);
            expect(footer.type).toBe('TextBlock');
            expect(footer.isSubtle).toBe(true);
            expect((footer.text as string)).toContain('4.2s');
        });

        it('should show step count', () => {
            const result = createMockResult();
            const footer = BuildMetadataFooter(result as never);
            expect((footer.text as string)).toContain('1 step');
        });

        it('should show token count', () => {
            const result = createMockResult();
            const footer = BuildMetadataFooter(result as never);
            expect((footer.text as string)).toContain('1,240 tokens');
        });

        it('should show "Completed" when no timing data available', () => {
            const result = createMockResult({ agentRun: {} });
            const footer = BuildMetadataFooter(result as never);
            expect(footer.text).toBe('Completed');
        });

        it('should show cost when available', () => {
            const result = createMockResult({
                agentRun: {
                    StartedAt: new Date('2025-01-01T00:00:00Z'),
                    CompletedAt: new Date('2025-01-01T00:00:02Z'),
                    Steps: [],
                    TotalTokensUsed: 500,
                    TotalCostRollup: 0.0345,
                },
            });
            const footer = BuildMetadataFooter(result as never);
            expect((footer.text as string)).toContain('$0.03');
        });
    });

    describe('buildErrorCard', () => {
        it('should create a full Adaptive Card with error message', () => {
            const card = BuildErrorCard('Something went wrong');
            expect(card.type).toBe('AdaptiveCard');
            expect(card.version).toBe('1.4');

            const body = card.body as Record<string, unknown>[];
            expect(body).toHaveLength(1);
            expect(body[0].color).toBe('Attention');
            expect((body[0].text as string)).toContain('Something went wrong');
        });
    });

    describe('buildRichAdaptiveCard', () => {
        it('should produce a valid Adaptive Card structure', () => {
            const agent = createMockAgent({ Name: 'Sage' });
            const card = BuildRichAdaptiveCard(null, agent as never, 'Hello!');

            expect(card.type).toBe('AdaptiveCard');
            expect(card.version).toBe('1.4');
            expect(card['$schema']).toBeDefined();
            expect(Array.isArray(card.body)).toBe(true);
        });

        it('should include agent header as first body element', () => {
            const agent = createMockAgent({ Name: 'Sage' });
            const card = BuildRichAdaptiveCard(null, agent as never, 'Hello!');
            const body = card.body as Record<string, unknown>[];
            expect(body[0].type).toBe('ColumnSet');
        });

        it('should include text content after header', () => {
            const agent = createMockAgent();
            const card = BuildRichAdaptiveCard(null, agent as never, 'Some response text');
            const body = card.body as Record<string, unknown>[];

            const textBlocks = body.filter(e => e.type === 'TextBlock' && !(e as Record<string, unknown>).isSubtle);
            expect(textBlocks.length).toBeGreaterThan(0);
        });

        it('should add separator to first text element', () => {
            const agent = createMockAgent();
            const card = BuildRichAdaptiveCard(null, agent as never, 'Response');
            const body = card.body as Record<string, unknown>[];

            // Second element (after ColumnSet) should have separator
            expect(body[1].separator).toBe(true);
        });

        it('should include metadata footer when agentRun is present', () => {
            const agent = createMockAgent();
            const result = createMockResult();
            const card = BuildRichAdaptiveCard(result as never, agent as never, 'Response');
            const body = card.body as Record<string, unknown>[];

            const footer = body.find(e =>
                e.type === 'TextBlock' && (e as Record<string, unknown>).isSubtle === true
            );
            expect(footer).toBeDefined();
            expect((footer as Record<string, unknown>).text as string).toContain('4.2s');
        });

        it('should include action buttons when commands are present', () => {
            const agent = createMockAgent();
            const result = createMockResult({
                actionableCommands: [
                    { type: 'open:url', label: 'Docs', url: 'https://docs.example.com' },
                ],
            });
            const card = BuildRichAdaptiveCard(result as never, agent as never, 'Response');
            const actions = card.actions as Record<string, unknown>[];
            expect(actions).toBeDefined();
            expect(actions.length).toBeGreaterThan(0);
            expect(actions[0].type).toBe('Action.OpenUrl');
        });

        it('should include Explorer action (not body link) when conversationId is provided', () => {
            const agent = createMockAgent();
            const result = createMockResult();
            const card = BuildRichAdaptiveCard(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com',
                conversationId: 'convo-123',
            });

            // Should NOT have inline body link
            const body = card.body as Record<string, unknown>[];
            const inlineLink = body.find(e =>
                e.type === 'TextBlock' &&
                typeof (e as Record<string, unknown>).text === 'string' &&
                ((e as Record<string, unknown>).text as string).includes('MJ Explorer')
            );
            expect(inlineLink).toBeUndefined();

            // Should have action button
            const actions = card.actions as Record<string, unknown>[];
            const explorerAction = actions?.find(a =>
                (a as Record<string, unknown>).title === 'Open in MJ Explorer'
            );
            expect(explorerAction).toBeDefined();
        });

        it('should include Explorer action when artifactId is provided', () => {
            const agent = createMockAgent();
            const result = createMockResult();
            const card = BuildRichAdaptiveCard(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com',
                artifactId: 'artifact-abc',
            });
            const actions = card.actions as Record<string, unknown>[];
            const explorerAction = actions?.find(a =>
                (a as Record<string, unknown>).title === 'View in MJ Explorer'
            );
            expect(explorerAction).toBeDefined();
        });

        it('should NOT include Explorer link when no explorerBaseURL', () => {
            const agent = createMockAgent();
            const result = createMockResult();
            const card = BuildRichAdaptiveCard(result as never, agent as never, 'Response');

            const actions = card.actions as Record<string, unknown>[] | undefined;
            const explorerAction = actions?.find(a =>
                typeof (a as Record<string, unknown>).title === 'string' &&
                ((a as Record<string, unknown>).title as string).includes('MJ Explorer')
            );
            expect(explorerAction).toBeUndefined();
        });

        it('should NOT include Explorer link when explorerBaseURL set but no IDs', () => {
            const agent = createMockAgent();
            const result = createMockResult();
            const card = BuildRichAdaptiveCard(result as never, agent as never, 'Response', {
                explorerBaseURL: 'https://explorer.example.com',
            });

            const actions = card.actions as Record<string, unknown>[] | undefined;
            const explorerAction = actions?.find(a =>
                typeof (a as Record<string, unknown>).title === 'string' &&
                ((a as Record<string, unknown>).title as string).includes('MJ Explorer')
            );
            expect(explorerAction).toBeUndefined();
        });
    });

    describe('unopenable file URIs', () => {
        const dataUri = 'data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,UEsDBBQ=';

        // Regression: Teams rendered Action.OpenUrl over a data: URI, so "Download document"
        // appeared and did nothing when clicked. MJ inlines file artifacts as data: URIs whenever
        // no file storage account is configured.
        it('should not render a button for a data: URI', () => {
            const cmds = [{ type: 'open:url', label: 'Download document', url: dataUri }];
            expect(BuildActionButtons(cmds as never)).toEqual([]);
        });

        it('should still render a button for an http(s) URL', () => {
            const cmds = [{ type: 'open:url', label: 'Download document', url: 'https://example.com/a.docx' }];
            const actions = BuildActionButtons(cmds as never);
            expect(actions).toHaveLength(1);
            expect(actions[0]['url']).toBe('https://example.com/a.docx');
        });

        // Security: Teams desktop hands an unrecognised scheme to the OS URI handler, so the
        // guard is an allow-list rather than a deny-list naming the inert schemes. A deny-list
        // that listed only data:/blob:/file: let every one of these through as a real button.
        it.each([
            ['javascript:', 'javascript:alert(1)'],
            ['vbscript:', 'vbscript:msgbox(1)'],
            ['an OS handler scheme', 'ms-msdt:/id PCWDiagnostic'],
            ['file:', 'file:///etc/passwd'],
        ])('should not render a button for %s', (_label, url) => {
            const cmds = [{ type: 'open:url', label: 'Click me', url }];
            expect(BuildActionButtons(cmds as never)).toEqual([]);
        });

        // Teams opens localhost fine (that is how the dev Explorer link works), so unlike Slack
        // it must NOT be screened out.
        it('should keep localhost buttons that Slack would reject', () => {
            const cmds = [{ type: 'open:url', label: 'Open', url: 'http://localhost:4201/x' }];
            expect(BuildActionButtons(cmds as never)).toHaveLength(1);
        });

        it('should name the dropped file in a body note', () => {
            const cmds = [{ type: 'open:url', label: 'Download document', url: dataUri }];
            const notes = BuildUnopenableResourceNotes(cmds as never);
            expect(notes).toHaveLength(1);
            expect(notes[0]['text']).toContain('Download document');
            expect(notes[0]['text']).toContain('View in MJ Explorer');
        });

        it('should produce no notes when every URL is openable', () => {
            const cmds = [{ type: 'open:url', label: 'Open', url: 'https://example.com/a' }];
            expect(BuildUnopenableResourceNotes(cmds as never)).toEqual([]);
        });
    });

    describe('buildResponseFormElements', () => {
        // Regression: the submit payload carried only { action } and Teams has no thread history,
        // so a form answer resolved to the DEFAULT agent — "@Query Builder ..." was answered by
        // Betty after the user filled in the form.
        it('should stamp the asking agent into the submit payload', () => {
            const form = {
                submitLabel: 'Send',
                questions: [{ id: 'q1', label: 'Which org?', type: { type: 'text' as const } }],
            };
            const els = BuildResponseFormElements(form as never, 'Query Builder');
            const actionSet = els.find(e => e['type'] === 'ActionSet') as Record<string, unknown>;
            const action = (actionSet['actions'] as Record<string, unknown>[])[0];

            expect(action['data']).toEqual({ action: 'mj:form_submit', mj_agent: 'Query Builder' });
        });

        it('should omit mj_agent when no agent name is supplied', () => {
            const form = {
                questions: [{ id: 'q1', label: 'Which org?', type: { type: 'text' as const } }],
            };
            const els = BuildResponseFormElements(form as never);
            const actionSet = els.find(e => e['type'] === 'ActionSet') as Record<string, unknown>;
            const action = (actionSet['actions'] as Record<string, unknown>[])[0];

            expect(action['data']).toEqual({ action: 'mj:form_submit' });
        });

        // mj_agent must not be mistaken for an answer — extractFormFields keys off `mj_form_`.
        it('should not name the agent key with the form-field prefix', () => {
            const form = {
                questions: [{ id: 'q1', label: 'Which org?', type: { type: 'text' as const } }],
            };
            const els = BuildResponseFormElements(form as never, 'Query Builder');
            const actionSet = els.find(e => e['type'] === 'ActionSet') as Record<string, unknown>;
            const data = (actionSet['actions'] as Record<string, unknown>[])[0]['data'] as Record<string, unknown>;

            expect(Object.keys(data).some(k => k.startsWith('mj_form_'))).toBe(false);
        });

        it('should render form title and description', () => {
            const form = {
                title: 'Campaign Settings',
                description: 'Configure your campaign',
                submitLabel: 'Launch',
                questions: [
                    { id: 'name', label: 'Name', required: true, type: { type: 'text' as const } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);

            const titleEl = elements.find(e =>
                e.type === 'TextBlock' && (e as Record<string, unknown>).text === '**Campaign Settings**'
            );
            expect(titleEl).toBeDefined();

            const descEl = elements.find(e =>
                e.type === 'TextBlock' && (e as Record<string, unknown>).text === 'Configure your campaign'
            );
            expect(descEl).toBeDefined();
        });

        it('should render Input.Text for text questions', () => {
            const form = {
                questions: [
                    { id: 'name', label: 'Your Name', required: true, type: { type: 'text' as const, placeholder: 'Enter name' } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.Text');
            expect(input).toBeDefined();
            expect((input as Record<string, unknown>).id).toBe('mj_form_name');
            expect((input as Record<string, unknown>).isRequired).toBe(true);
            expect((input as Record<string, unknown>).placeholder).toBe('Enter name');
        });

        it('should render multiline Input.Text for textarea questions', () => {
            const form = {
                questions: [
                    { id: 'bio', label: 'Bio', required: false, type: { type: 'textarea' as const } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.Text');
            expect(input).toBeDefined();
            expect((input as Record<string, unknown>).isMultiline).toBe(true);
        });

        it('should render Input.Number for number questions', () => {
            const form = {
                questions: [
                    { id: 'age', label: 'Age', required: true, type: { type: 'number' as const, min: 0, max: 120 } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.Number');
            expect(input).toBeDefined();
            expect((input as Record<string, unknown>).min).toBe(0);
            expect((input as Record<string, unknown>).max).toBe(120);
        });

        it('should render Input.Date for date questions', () => {
            const form = {
                questions: [
                    { id: 'dob', label: 'Date of Birth', type: { type: 'date' as const } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.Date');
            expect(input).toBeDefined();
        });

        it('should render Input.Time for time questions', () => {
            const form = {
                questions: [
                    { id: 'start', label: 'Start Time', type: { type: 'time' as const } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.Time');
            expect(input).toBeDefined();
        });

        it('should render expanded Input.ChoiceSet for radio questions', () => {
            const form = {
                questions: [{
                    id: 'color', label: 'Color', required: true,
                    type: {
                        type: 'radio' as const,
                        options: [{ value: 'red', label: 'Red' }, { value: 'blue', label: 'Blue' }],
                    },
                }],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.ChoiceSet');
            expect(input).toBeDefined();
            expect((input as Record<string, unknown>).style).toBe('Expanded');
            expect((input as Record<string, unknown>).choices).toHaveLength(2);
        });

        it('should render compact Input.ChoiceSet for dropdown questions', () => {
            const form = {
                questions: [{
                    id: 'size', label: 'Size',
                    type: {
                        type: 'dropdown' as const,
                        options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }],
                    },
                }],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.ChoiceSet');
            expect(input).toBeDefined();
            expect((input as Record<string, unknown>).style).toBe('Compact');
        });

        it('should render multi-select Input.ChoiceSet for checkbox questions', () => {
            const form = {
                questions: [{
                    id: 'toppings', label: 'Toppings',
                    type: {
                        type: 'checkbox' as const,
                        options: [{ value: 'cheese', label: 'Cheese' }, { value: 'pepperoni', label: 'Pepperoni' }],
                    },
                }],
            };
            const elements = BuildResponseFormElements(form as never);
            const input = elements.find(e => e.type === 'Input.ChoiceSet');
            expect(input).toBeDefined();
            expect((input as Record<string, unknown>).isMultiSelect).toBe(true);
        });

        it('should render ColumnSet with two date inputs for daterange', () => {
            const form = {
                questions: [
                    { id: 'period', label: 'Period', type: { type: 'daterange' as const } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);
            const columnSet = elements.find(e => e.type === 'ColumnSet');
            expect(columnSet).toBeDefined();
            const columns = (columnSet as Record<string, unknown>).columns as Record<string, unknown>[];
            expect(columns).toHaveLength(2);
        });

        it('should include submit ActionSet', () => {
            const form = {
                submitLabel: 'Go',
                questions: [
                    { id: 'q', label: 'Q', type: { type: 'text' as const } },
                ],
            };
            const elements = BuildResponseFormElements(form as never);
            const actionSet = elements.find(e => e.type === 'ActionSet');
            expect(actionSet).toBeDefined();
            const actions = (actionSet as Record<string, unknown>).actions as Record<string, unknown>[];
            expect(actions[0].title).toBe('Go');
            expect(actions[0].style).toBe('positive');
        });

        it('should render form in full card when responseForm is present', () => {
            const agent = createMockAgent();
            const result = createMockResult({
                responseForm: {
                    title: 'Pick One',
                    questions: [{
                        id: 'choice', label: 'Option', required: true,
                        type: {
                            type: 'buttongroup' as const,
                            options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }],
                        },
                    }],
                },
            });
            const card = BuildRichAdaptiveCard(result as never, agent as never, 'Please choose:');
            const body = card.body as Record<string, unknown>[];

            const choiceSet = body.find(e => e.type === 'Input.ChoiceSet');
            expect(choiceSet).toBeDefined();

            const actionSet = body.find(e => e.type === 'ActionSet');
            expect(actionSet).toBeDefined();
        });
    });

    describe('payload size enforcement', () => {
        it('should pass through cards under the size limit', () => {
            const agent = createMockAgent();
            const card = BuildRichAdaptiveCard(null, agent as never, 'Short response');
            const payloadSize = JSON.stringify(card).length;
            expect(payloadSize).toBeLessThan(24_000);
        });

        it('should truncate large payloads', () => {
            const agent = createMockAgent();
            // 100 paragraphs × ~2000 chars each = ~200KB raw; triggers progressive truncation
            const longText = Array.from({ length: 100 }, (_, i) =>
                `Paragraph ${i}: ${'Lorem ipsum dolor sit amet. '.repeat(70)}`
            ).join('\n\n');

            const card = BuildRichAdaptiveCard(null, agent as never, longText);
            const payloadSize = JSON.stringify(card).length;
            // Should be near or under 24KB limit (with truncation notice overhead)
            expect(payloadSize).toBeLessThan(30_000);
        });

        it('should add truncation notice when content is trimmed', () => {
            const agent = createMockAgent();
            const longText = Array.from({ length: 100 }, (_, i) =>
                `Paragraph ${i}: ${'Lorem ipsum dolor sit amet. '.repeat(70)}`
            ).join('\n\n');

            const card = BuildRichAdaptiveCard(null, agent as never, longText);
            const body = card.body as Record<string, unknown>[];

            const truncationNotice = body.find(e =>
                e.type === 'TextBlock' &&
                typeof (e as Record<string, unknown>).text === 'string' &&
                ((e as Record<string, unknown>).text as string).toLowerCase().includes('truncat')
            );
            expect(truncationNotice).toBeDefined();
        });
    });
});

describe('BuildUnopenableResourceNotes — compose:email', () => {
    // Teams drops a mailto: Action.OpenUrl (isOpenableURI is http/https only), so without a body
    // note the command renders as nothing and the user never learns a draft exists.
    const cmd = (over: Partial<ComposeEmailCommand> = {}): ComposeEmailCommand => ({
        type: 'compose:email',
        label: 'Open draft in Mail',
        to: ['bob@example.com'],
        subject: 'Membership renewal',
        ...over,
    });

    it('emits a note naming the draft and the route back to Explorer', () => {
        const notes = BuildUnopenableResourceNotes([cmd()]);
        expect(notes.length).toBe(1);
        const text = JSON.stringify(notes);
        expect(text).toContain('Open draft in Mail');
        expect(text).toContain('View in MJ Explorer');
    });

    // A Teams channel or group chat is a shared, retained surface: correspondence metadata safe for
    // the person who will send the mail is not safe for every participant.
    it('discloses neither the recipient nor the subject in the card', () => {
        const notes = BuildUnopenableResourceNotes([cmd({ to: ['private.person@example.com'], subject: 'Confidential: settlement terms' })]);
        const text = JSON.stringify(notes);
        expect(text).not.toContain('private.person@example.com');
        expect(text).not.toContain('settlement');
        expect(text).toContain('View in MJ Explorer');
    });

    it('never puts a mailto: URL in an action button', () => {
        const actions = BuildActionButtons([cmd()]);
        expect(JSON.stringify(actions)).not.toContain('mailto:');
        expect(actions).toHaveLength(0);
    });

    it('still names the draft with no recipient', () => {
        expect(JSON.stringify(BuildUnopenableResourceNotes([cmd({ to: undefined })]))).toContain('Open draft in Mail');
    });

    // `??` would let an empty label through and render "✉️ _ — email draft available…".
    it('falls back to "Email draft" when the label is empty, matching Slack', () => {
        const text = String((BuildUnopenableResourceNotes([cmd({ label: '' })])[0] as { text: string }).text);
        expect(text.startsWith('✉️ _Email draft — ')).toBe(true);
    });

    // An Adaptive Card TextBlock renders a markdown subset INCLUDING links, and every field here
    // is agent-authored — so an injected subject must not become a live hyperlink in an MJ card.
    it('escapes markdown so agent text cannot inject a link', () => {
        const notes = BuildUnopenableResourceNotes([cmd({ label: 'Renewal [click here](https://evil.example)' })]);
        const text = String((notes[0] as { text: string }).text);
        expect(text).not.toContain('[click here](https://evil.example)');
        expect(text).toContain('\\[click here\\]');
    });

    it('escapes underscores so agent text cannot break out of the italics', () => {
        const notes = BuildUnopenableResourceNotes([cmd({ label: 'a_b_c' })]);
        expect(String((notes[0] as { text: string }).text)).toContain('a\\_b\\_c');
    });
});

describe('report summary', () => {
    // A report runs as a live component in Explorer, so the card names it and opens it there.
    it('shows the report title and description and an "Open report" button', () => {
        const card = BuildRichAdaptiveCard(
            createMockResult() as never,
            createMockAgent() as never,
            'Here is your report.',
            {
                explorerBaseURL: 'https://explorer.example.com/',
                artifactId: 'art-1',
                report: { Title: 'Sales by Region', Description: 'Revenue per region this quarter.' },
            }
        );

        const body = JSON.stringify(card.body);
        expect(body).toContain('Sales by Region');
        expect(body).toContain('Revenue per region this quarter.');
        expect(card.actions).toContainEqual({
            type: 'Action.OpenUrl',
            title: 'Open report',
            url: 'https://explorer.example.com/resource/artifact/art-1',
        });
    });
});

describe('data preview', () => {
    type CardElement = Record<string, unknown>;

    /** Every element in the card JSON whose `type` is `type`. */
    function findAll(node: unknown, type: string): CardElement[] {
        if (Array.isArray(node)) return node.flatMap((child) => findAll(child, type));
        if (!node || typeof node !== 'object') return [];
        const element = node as CardElement;
        const own = element.type === type ? [element] : [];
        return [...own, ...Object.values(element).flatMap((child) => findAll(child, type))];
    }

    /** The text of each cell in a table row. */
    function cellTexts(row: CardElement): string[] {
        return (row.cells as CardElement[]).map((cell) => String(((cell.items as CardElement[])[0]).text));
    }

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

    function buildCard(preview: DataPreview): CardElement {
        return BuildRichAdaptiveCard(
            createMockResult() as never,
            createMockAgent() as never,
            'Identified 361 actions that have more than 7 parameters.',
            { explorerBaseURL: 'https://explorer.example.com', artifactId: 'art-1', dataPreview: preview }
        );
    }

    /** The Action.ToggleVisibility button with this title. */
    function toggleTitled(card: CardElement, title: string): CardElement | undefined {
        return findAll(card.body, 'Action.ToggleVisibility').find((toggle) => toggle.title === title);
    }

    it('shows the title, the row count, the first rows in a table and the SQL behind a "Show SQL" button', () => {
        const card = buildCard(dataPreview());

        expect(card.version).toBe('1.5');
        const rows = findAll(card.body, 'Table')[0].rows as CardElement[];
        expect(cellTexts(rows[0])).toEqual(['Action', 'Parameters']);
        expect(cellTexts(rows[1])).toEqual(['Action 1', '40']);
        const body = JSON.stringify(card.body);
        expect(body).toContain('Actions with more than 7 parameters');
        expect(body).toContain('First 25 of 361 rows');

        const toggle = toggleTitled(card, 'Show SQL')!;
        const sqlId = (toggle.targetElements as string[])[0];
        const sqlContainer = findAll(card.body, 'Container').find((c) => c.id === sqlId);
        expect(sqlContainer?.isVisible).toBe(false);
        expect(JSON.stringify(sqlContainer)).toContain('SELECT Name FROM __mj.vwActions');
        expect(card.actions).toContainEqual(expect.objectContaining({
            type: 'Action.OpenUrl',
            url: 'https://explorer.example.com/resource/artifact/art-1',
        }));
    });

    it('uses the full width of the message', () => {
        const card = buildCard(dataPreview());

        expect(card.msteams).toEqual({ width: 'Full' });
    });

    it('shows the first 10 rows and puts the other rows behind a "Show 15 more rows" button', () => {
        const card = buildCard(dataPreview());

        const [visibleTable, moreTable] = findAll(card.body, 'Table');
        const visibleRows = visibleTable.rows as CardElement[];
        expect(visibleRows.slice(1).map(cellTexts)).toEqual(Array.from({ length: 10 }, (_, i) => [`Action ${i + 1}`, String(40 - i)]));
        const moreRows = moreTable.rows as CardElement[];
        expect(moreRows.map(cellTexts)).toEqual(Array.from({ length: 15 }, (_, i) => [`Action ${i + 11}`, String(30 - i)]));
        expect(moreTable.columns).toEqual(visibleTable.columns);

        const moreContainer = findAll(card.body, 'Container').find((c) => (c.items as CardElement[]).includes(moreTable))!;
        expect(moreContainer.isVisible).toBe(false);
        const showMore = toggleTitled(card, 'Show 15 more rows')!;
        const showFewer = toggleTitled(card, 'Show fewer rows')!;
        expect(showMore.targetElements).toContain(moreContainer.id);
        expect(showFewer.targetElements).toEqual(showMore.targetElements);
        const fewerButtons = findAll(card.body, 'ActionSet').find((set) => (set.actions as CardElement[]).includes(showFewer))!;
        expect(fewerButtons.isVisible).toBe(false);
    });

    it('shows fewer rows when 25 rows do not fit in the card size limit', () => {
        const wideValue = 'v'.repeat(300);
        const card = buildCard(dataPreview({
            Columns: Array.from({ length: 5 }, (_, i) => `Column ${i + 1}`),
            Rows: Array.from({ length: 25 }, () => Array.from({ length: 5 }, () => wideValue)),
        }));

        expect(JSON.stringify(card).length).toBeLessThanOrEqual(24_000);
        const tableRows = findAll(card.body, 'Table').reduce((sum, table) => sum + (table.rows as CardElement[]).length, 0);
        const shown = tableRows - 1;
        expect(shown).toBeGreaterThan(0);
        expect(shown).toBeLessThan(25);
        expect(JSON.stringify(card.body)).toContain(`First ${shown} of 361 rows`);
    });

    it('shows at most 5 columns and says how many columns it leaves out', () => {
        const card = buildCard(dataPreview({
            Columns: Array.from({ length: 11 }, (_, i) => `Column ${i + 1}`),
            Rows: [Array.from({ length: 11 }, (_, i) => `value ${i + 1}`)],
            TotalRowCount: 1,
        }));

        const header = (findAll(card.body, 'Table')[0].rows as CardElement[])[0];
        expect(cellTexts(header)).toEqual(Array.from({ length: 5 }, (_, i) => `Column ${i + 1}`));
        expect(JSON.stringify(card.body)).toContain('6 more columns');
    });

    it('makes each column as wide as its longest value or header word, up to a limit', () => {
        const card = buildCard(dataPreview({
            Columns: ['Action Name', 'Type', 'Total Parameters', 'Description', 'Notes'],
            Rows: [
                ['HubSpot - Search Contact', 'Custom', '31', 'd'.repeat(100), 'n'.repeat(40)],
                ['HubSpot - Get', 'Custom', '28', 'short', 'short'],
            ],
        }));

        const [name, type, parameters, description, notes] = (findAll(card.body, 'Table')[0].columns as CardElement[]).map((c) => c.width as number);
        // "HubSpot - Search Contact" is longer than the header word "Parameters", which is longer than "Custom".
        expect(name).toBeGreaterThan(parameters);
        expect(parameters).toBeGreaterThan(type);
        // Very long values do not take all the width.
        expect(description).toBe(notes);
        expect(description).toBeGreaterThan(name);
    });

    it('aligns number columns to the right', () => {
        const card = buildCard(dataPreview());

        const [action, parameters] = findAll(card.body, 'Table')[0].columns as CardElement[];
        expect(action.horizontalCellContentAlignment).toBeUndefined();
        expect(parameters.horizontalCellContentAlignment).toBe('Right');
    });
});
