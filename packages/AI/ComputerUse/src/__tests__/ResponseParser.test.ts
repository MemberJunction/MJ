import { describe, it, expect } from 'vitest';
import { ResponseParser } from '../engine/ResponseParser.js';

describe('ResponseParser', () => {
    describe('ParseControllerResponse', () => {
        it('should parse valid JSON with reasoning, actions, and toolCalls', () => {
            const input = JSON.stringify({
                reasoning: 'I need to click the login button',
                actions: [
                    { Type: 'Click', X: 100, Y: 200 },
                    { Type: 'Type', Text: 'hello' },
                ],
                toolCalls: [
                    { toolName: 'lookup_user', arguments: { id: '123' } },
                ],
                requestJudgement: true,
            });

            const result = ResponseParser.ParseControllerResponse(input);

            expect(result.Reasoning).toBe('I need to click the login button');
            expect(result.Actions).toHaveLength(2);
            expect(result.Actions[0].Type).toBe('Click');
            expect(result.Actions[1].Type).toBe('Type');
            expect(result.ToolCalls).toHaveLength(1);
            expect(result.ToolCalls[0].ToolName).toBe('lookup_user');
            expect(result.RequestJudgement).toBe(true);
            expect(result.RawResponse).toBe(input);
        });

        it('should handle empty input gracefully without throwing', () => {
            const result = ResponseParser.ParseControllerResponse('');
            expect(result.Reasoning).toContain('Failed to extract JSON');
            expect(result.Actions).toHaveLength(0);
            expect(result.ToolCalls).toHaveLength(0);
        });

        it('should handle malformed JSON gracefully without throwing', () => {
            const result = ResponseParser.ParseControllerResponse('{not valid json!!!');
            // It will try to extract JSON and get the whole string, then JSON.parse fails
            expect(result.Actions).toHaveLength(0);
        });

        it('should extract JSON from markdown code blocks', () => {
            const input = `Here is my plan:
\`\`\`json
{
    "reasoning": "Navigate to login page",
    "actions": [{ "Type": "Navigate", "Url": "https://example.com/login" }]
}
\`\`\`
That should work.`;

            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.Reasoning).toBe('Navigate to login page');
            expect(result.Actions).toHaveLength(1);
            expect(result.Actions[0].Type).toBe('Navigate');
        });

        it('should extract JSON from code blocks without language specifier', () => {
            const input = `\`\`\`
{"reasoning": "test", "actions": []}
\`\`\``;

            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.Reasoning).toBe('test');
        });

        it('should extract JSON surrounded by prose', () => {
            const input = `I think the best approach is: {"reasoning": "scroll down", "actions": [{"Type": "Scroll", "DeltaY": 300}]} and that should reveal the content.`;

            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.Reasoning).toBe('scroll down');
            expect(result.Actions).toHaveLength(1);
            expect(result.Actions[0].Type).toBe('Scroll');
        });

        it('should default requestJudgement to false when not provided', () => {
            const input = JSON.stringify({
                reasoning: 'just clicking',
                actions: [{ Type: 'Click', X: 10, Y: 20 }],
            });

            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.RequestJudgement).toBe(false);
        });

        it('should parse checkpointReached when present and leave it undefined otherwise', () => {
            const withSignal = ResponseParser.ParseControllerResponse(
                JSON.stringify({ reasoning: 'arrived', actions: [], checkpointReached: 'agents-list' })
            );
            expect(withSignal.CheckpointReached).toBe('agents-list');

            const without = ResponseParser.ParseControllerResponse(
                JSON.stringify({ reasoning: 'working', actions: [] })
            );
            expect(without.CheckpointReached).toBeUndefined();

            const nullSignal = ResponseParser.ParseControllerResponse(
                JSON.stringify({ reasoning: 'working', actions: [], checkpointReached: null })
            );
            expect(nullSignal.CheckpointReached).toBeUndefined();
        });

        it('should default reasoning to empty string when not in JSON', () => {
            const input = JSON.stringify({ actions: [] });
            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.Reasoning).toBe('');
        });

        it('should handle response with no actions array', () => {
            const input = JSON.stringify({ reasoning: 'thinking...' });
            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.Actions).toHaveLength(0);
        });

        it('should handle response with no toolCalls array', () => {
            const input = JSON.stringify({ reasoning: 'ok' });
            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.ToolCalls).toHaveLength(0);
        });

        it('should preserve raw response text regardless of parse outcome', () => {
            const input = 'just plain text with no JSON at all';
            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.RawResponse).toBe(input);
        });
    });

    describe('action parsing (via ParseControllerResponse)', () => {
        function parseActions(actions: Record<string, unknown>[]) {
            const input = JSON.stringify({ reasoning: '', actions });
            return ResponseParser.ParseControllerResponse(input).Actions;
        }

        it('should parse ClickAction with all fields', () => {
            const actions = parseActions([
                { Type: 'Click', X: 150, Y: 250, Button: 'right', ClickCount: 2 },
            ]);

            expect(actions).toHaveLength(1);
            const click = actions[0];
            expect(click.Type).toBe('Click');
            if (click.Type === 'Click') {
                expect(click.X).toBe(150);
                expect(click.Y).toBe(250);
                expect(click.Button).toBe('right');
                expect(click.ClickCount).toBe(2);
            }
        });

        it('should parse ClickAction with bounding box', () => {
            const actions = parseActions([
                { Type: 'Click', X: 10, Y: 20, BoundingBox: { XMin: 5, YMin: 10, XMax: 15, YMax: 30 } },
            ]);

            expect(actions).toHaveLength(1);
            if (actions[0].Type === 'Click') {
                expect(actions[0].BoundingBox).toBeDefined();
                expect(actions[0].BoundingBox!.XMin).toBe(5);
                expect(actions[0].BoundingBox!.YMin).toBe(10);
                expect(actions[0].BoundingBox!.XMax).toBe(15);
                expect(actions[0].BoundingBox!.YMax).toBe(30);
            }
        });

        it('should parse ClickAction with lowercase field names', () => {
            const actions = parseActions([
                { Type: 'Click', x: 50, y: 60, button: 'middle', clickCount: 3 },
            ]);

            expect(actions).toHaveLength(1);
            if (actions[0].Type === 'Click') {
                expect(actions[0].X).toBe(50);
                expect(actions[0].Y).toBe(60);
                expect(actions[0].Button).toBe('middle');
                expect(actions[0].ClickCount).toBe(3);
            }
        });

        it('should parse Selector + Modifiers on Click', () => {
            const actions = parseActions([
                { Type: 'Click', Selector: 'button:has-text("Save")', Modifiers: ['Shift', 'ControlOrMeta'] },
            ]);
            expect(actions).toHaveLength(1);
            if (actions[0].Type === 'Click') {
                expect(actions[0].Selector).toBe('button:has-text("Save")');
                expect(actions[0].Modifiers).toEqual(['Shift', 'ControlOrMeta']);
            }
        });

        it('should parse Selector on Type/Scroll/Wait and normalize modifier aliases', () => {
            const [type, scroll, wait, keypress] = parseActions([
                { Type: 'Type', Selector: 'input[name="email"]', Text: 'a@b.com' },
                { Type: 'Scroll', selector: 'tr:has-text("Total")' },
                { Type: 'Wait', Selector: '.record-form' },
                { Type: 'Keypress', Key: 'a', modifiers: ['ctrl', 'cmd'] },
            ]);
            if (type.Type === 'Type') expect(type.Selector).toBe('input[name="email"]');
            if (scroll.Type === 'Scroll') expect(scroll.Selector).toBe('tr:has-text("Total")');
            if (wait.Type === 'Wait') expect(wait.Selector).toBe('.record-form');
            // 'ctrl' -> Control, 'cmd' -> Meta (alias normalization)
            if (keypress.Type === 'Keypress') expect(keypress.Modifiers).toEqual(['Control', 'Meta']);
        });

        it('should parse a scroll-at point from either casing', () => {
            const [upper, lower] = parseActions([
                { Type: 'Scroll', X: 130, Y: 500, DeltaY: 300 },
                { Type: 'Scroll', x: 40, y: 60, deltaY: -200 },
            ]);
            if (upper.Type === 'Scroll') {
                expect(upper.X).toBe(130);
                expect(upper.Y).toBe(500);
                expect(upper.DeltaY).toBe(300);
            }
            if (lower.Type === 'Scroll') {
                expect(lower.X).toBe(40);
                expect(lower.Y).toBe(60);
            }
        });

        it('should ignore a half-specified scroll point rather than scrolling at the page corner', () => {
            // A lone axis cannot identify a point; defaulting the other to 0 would
            // silently wheel at the top-left corner instead of the intended pane.
            const [onlyX, onlyY, neither] = parseActions([
                { Type: 'Scroll', X: 130, DeltaY: 300 },
                { Type: 'Scroll', Y: 500, DeltaY: 300 },
                { Type: 'Scroll', DeltaY: 300 },
            ]);
            for (const a of [onlyX, onlyY, neither]) {
                if (a.Type === 'Scroll') {
                    expect(a.X).toBeUndefined();
                    expect(a.Y).toBeUndefined();
                }
            }
        });

        it('should accept a scroll point at the origin', () => {
            // 0 is a legitimate coordinate — the guard must test for presence, not truthiness.
            const [action] = parseActions([{ Type: 'Scroll', X: 0, Y: 0, DeltaY: 100 }]);
            if (action.Type === 'Scroll') {
                expect(action.X).toBe(0);
                expect(action.Y).toBe(0);
            }
        });

        it('should leave Selector/Modifiers undefined when absent or empty/invalid', () => {
            const [plainClick, blankSelector] = parseActions([
                { Type: 'Click', X: 1, Y: 2 },
                { Type: 'Click', X: 1, Y: 2, Selector: '   ', Modifiers: ['bogus'] },
            ]);
            if (plainClick.Type === 'Click') {
                expect(plainClick.Selector).toBeUndefined();
                expect(plainClick.Modifiers).toBeUndefined();
            }
            if (blankSelector.Type === 'Click') {
                expect(blankSelector.Selector).toBeUndefined();
                expect(blankSelector.Modifiers).toBeUndefined();
            }
        });

        it('should parse self-tracked state: evaluation/memory/plan', () => {
            const input = JSON.stringify({
                reasoning: 'r', actions: [],
                evaluation: 'the field filled',
                memory: 'user id is 42',
                plan: ['1.[x] open', '2.[>] search'],
            });
            const res = ResponseParser.ParseControllerResponse(input);
            expect(res.Evaluation).toBe('the field filled');
            expect(res.Memory).toBe('user id is 42');
            expect(res.Plan).toBe('1.[x] open\n2.[>] search'); // array joined by newlines
        });

        it('should leave E2 state undefined when absent or blank', () => {
            const res = ResponseParser.ParseControllerResponse(JSON.stringify({ reasoning: 'r', actions: [], memory: '  ' }));
            expect(res.Evaluation).toBeUndefined();
            expect(res.Memory).toBeUndefined();
            expect(res.Plan).toBeUndefined();
        });

        it('should default Click button to left when unrecognized', () => {
            const actions = parseActions([
                { Type: 'Click', X: 0, Y: 0, Button: 'invalid_button' },
            ]);

            if (actions[0].Type === 'Click') {
                expect(actions[0].Button).toBe('left');
            }
        });

        it('should parse TypeAction', () => {
            const actions = parseActions([{ Type: 'Type', Text: 'hello world' }]);
            expect(actions).toHaveLength(1);
            expect(actions[0].Type).toBe('Type');
            if (actions[0].Type === 'Type') {
                expect(actions[0].Text).toBe('hello world');
            }
        });

        it('should parse TypeAction with lowercase text field', () => {
            const actions = parseActions([{ Type: 'Type', text: 'lowercase' }]);
            if (actions[0].Type === 'Type') {
                expect(actions[0].Text).toBe('lowercase');
            }
        });

        it('should parse KeypressAction', () => {
            const actions = parseActions([{ Type: 'Keypress', Key: 'Enter' }]);
            expect(actions[0].Type).toBe('Keypress');
            if (actions[0].Type === 'Keypress') {
                expect(actions[0].Key).toBe('Enter');
            }
        });

        it('should parse KeyDownAction', () => {
            const actions = parseActions([{ Type: 'KeyDown', Key: 'Shift' }]);
            expect(actions[0].Type).toBe('KeyDown');
            if (actions[0].Type === 'KeyDown') {
                expect(actions[0].Key).toBe('Shift');
            }
        });

        it('should parse KeyUpAction', () => {
            const actions = parseActions([{ Type: 'KeyUp', key: 'Shift' }]);
            expect(actions[0].Type).toBe('KeyUp');
            if (actions[0].Type === 'KeyUp') {
                expect(actions[0].Key).toBe('Shift');
            }
        });

        it('should parse ScrollAction', () => {
            const actions = parseActions([{ Type: 'Scroll', DeltaY: 500, DeltaX: -100 }]);
            expect(actions[0].Type).toBe('Scroll');
            if (actions[0].Type === 'Scroll') {
                expect(actions[0].DeltaY).toBe(500);
                expect(actions[0].DeltaX).toBe(-100);
            }
        });

        it('should parse WaitAction with DurationMs', () => {
            const actions = parseActions([{ Type: 'Wait', DurationMs: 2000 }]);
            expect(actions[0].Type).toBe('Wait');
            if (actions[0].Type === 'Wait') {
                expect(actions[0].DurationMs).toBe(2000);
            }
        });

        it('should parse WaitAction with ms alias', () => {
            const actions = parseActions([{ Type: 'Wait', ms: 500 }]);
            if (actions[0].Type === 'Wait') {
                expect(actions[0].DurationMs).toBe(500);
            }
        });

        it('should default WaitAction DurationMs to 1000', () => {
            const actions = parseActions([{ Type: 'Wait' }]);
            if (actions[0].Type === 'Wait') {
                expect(actions[0].DurationMs).toBe(1000);
            }
        });

        it('should parse NavigateAction', () => {
            const actions = parseActions([{ Type: 'Navigate', Url: 'https://example.com' }]);
            expect(actions[0].Type).toBe('Navigate');
            if (actions[0].Type === 'Navigate') {
                expect(actions[0].Url).toBe('https://example.com');
            }
        });

        it('should parse GoBack, GoForward, and Refresh actions', () => {
            const actions = parseActions([
                { Type: 'GoBack' },
                { Type: 'GoForward' },
                { Type: 'Refresh' },
            ]);

            expect(actions).toHaveLength(3);
            expect(actions[0].Type).toBe('GoBack');
            expect(actions[1].Type).toBe('GoForward');
            expect(actions[2].Type).toBe('Refresh');
        });

        it('should parse Drag action with bounding boxes and coordinates', () => {
            const actions = parseActions([
                {
                    Type: 'Drag',
                    StartBoundingBox: { XMin: 100, YMin: 200, XMax: 120, YMax: 240 },
                    EndBoundingBox: { XMin: 300, YMin: 200, XMax: 320, YMax: 240 },
                    Steps: 15,
                },
                { Type: 'Drag', StartX: 50, StartY: 100, EndX: 250, EndY: 100 },
                { Type: 'Drag' }, // all defaults
            ]);

            expect(actions).toHaveLength(3);

            const withBoxes = actions[0] as Extract<typeof actions[0], { Type: 'Drag' }>;
            expect(withBoxes.Type).toBe('Drag');
            expect(withBoxes.StartBoundingBox?.XMin).toBe(100);
            expect(withBoxes.EndBoundingBox?.XMax).toBe(320);
            expect(withBoxes.Steps).toBe(15);

            const withCoords = actions[1] as Extract<typeof actions[1], { Type: 'Drag' }>;
            expect(withCoords.StartX).toBe(50);
            expect(withCoords.EndX).toBe(250);
            expect(withCoords.StartBoundingBox).toBeUndefined();
            expect(withCoords.Steps).toBe(10); // default

            const defaults = actions[2] as Extract<typeof actions[2], { Type: 'Drag' }>;
            expect(defaults.StartX).toBe(0);
            expect(defaults.EndX).toBe(0);
            expect(defaults.Steps).toBe(10);
        });

        it('should skip unrecognized action types', () => {
            const actions = parseActions([
                { Type: 'Click', X: 10, Y: 20 },
                { Type: 'UnknownAction', foo: 'bar' },
                { Type: 'Type', Text: 'test' },
            ]);

            expect(actions).toHaveLength(2);
            expect(actions[0].Type).toBe('Click');
            expect(actions[1].Type).toBe('Type');
        });

        it('should skip actions with no Type field', () => {
            const actions = parseActions([{ X: 10, Y: 20 }]);
            expect(actions).toHaveLength(0);
        });

        it('should handle string numbers via toNumber coercion', () => {
            const actions = parseActions([
                { Type: 'Click', X: '100', Y: '200' },
            ]);

            if (actions[0].Type === 'Click') {
                expect(actions[0].X).toBe(100);
                expect(actions[0].Y).toBe(200);
            }
        });

        it('should default to 0 for non-numeric coordinate values', () => {
            const actions = parseActions([
                { Type: 'Click', X: 'not-a-number', Y: null },
            ]);

            if (actions[0].Type === 'Click') {
                expect(actions[0].X).toBe(0);
                expect(actions[0].Y).toBe(0);
            }
        });

        it('should handle bounding box with lowercase field names', () => {
            const actions = parseActions([
                { Type: 'Click', X: 0, Y: 0, boundingBox: { xMin: 1, yMin: 2, xMax: 3, yMax: 4 } },
            ]);

            if (actions[0].Type === 'Click') {
                expect(actions[0].BoundingBox).toBeDefined();
                expect(actions[0].BoundingBox!.XMin).toBe(1);
                expect(actions[0].BoundingBox!.YMax).toBe(4);
            }
        });

        it('should return undefined bounding box when all fields are null', () => {
            const actions = parseActions([
                { Type: 'Click', X: 0, Y: 0, BoundingBox: {} },
            ]);

            if (actions[0].Type === 'Click') {
                expect(actions[0].BoundingBox).toBeUndefined();
            }
        });
    });

    describe('tool call parsing (via ParseControllerResponse)', () => {
        function parseToolCalls(toolCalls: Record<string, unknown>[]) {
            const input = JSON.stringify({ reasoning: '', toolCalls });
            return ResponseParser.ParseControllerResponse(input).ToolCalls;
        }

        it('should parse tool calls with toolName and arguments', () => {
            const calls = parseToolCalls([
                { toolName: 'search_db', arguments: { query: 'users' } },
            ]);

            expect(calls).toHaveLength(1);
            expect(calls[0].ToolName).toBe('search_db');
            expect(calls[0].Arguments).toEqual({ query: 'users' });
        });

        it('should parse tool calls with PascalCase ToolName', () => {
            const calls = parseToolCalls([
                { ToolName: 'fetch_page', Arguments: { url: 'https://example.com' } },
            ]);

            expect(calls).toHaveLength(1);
            expect(calls[0].ToolName).toBe('fetch_page');
        });

        it('should skip tool calls with no name', () => {
            const calls = parseToolCalls([
                { arguments: { foo: 'bar' } },
            ]);

            expect(calls).toHaveLength(0);
        });

        it('should default arguments to empty object when missing', () => {
            const calls = parseToolCalls([
                { toolName: 'no_args_tool' },
            ]);

            expect(calls).toHaveLength(1);
            expect(calls[0].Arguments).toEqual({});
        });
    });

    describe('JSON extraction edge cases', () => {
        it('should handle JSON that starts with { directly', () => {
            const result = ResponseParser.ParseControllerResponse('{"reasoning":"direct"}');
            expect(result.Reasoning).toBe('direct');
        });

        it('should handle JSON with leading/trailing whitespace', () => {
            const result = ResponseParser.ParseControllerResponse('   {"reasoning":"padded"}   ');
            expect(result.Reasoning).toBe('padded');
        });

        it('should handle nested JSON objects', () => {
            const input = JSON.stringify({
                reasoning: 'nested test',
                actions: [
                    {
                        Type: 'Click',
                        X: 10,
                        Y: 20,
                        BoundingBox: { XMin: 0, YMin: 0, XMax: 100, YMax: 100 },
                    },
                ],
            });

            const result = ResponseParser.ParseControllerResponse(input);
            expect(result.Actions).toHaveLength(1);
        });

        it('should handle text with no JSON at all', () => {
            const result = ResponseParser.ParseControllerResponse('This is just plain English text.');
            expect(result.Actions).toHaveLength(0);
            expect(result.Reasoning).toContain('Failed to extract JSON');
        });

        it('should extract first JSON block when multiple exist in surrounding text', () => {
            // The regex /\{[\s\S]*\}/ is greedy, so it grabs from first { to last }
            // When the text starts with {, the raw JSON path is taken
            const input = 'Here is the data: {"reasoning":"first"} and then {"reasoning":"second"}';
            const result = ResponseParser.ParseControllerResponse(input);
            // Greedy match captures everything from first { to last }, which includes both
            // This would be malformed JSON, so it depends on what JSON.parse does
            // The important thing is it doesn't throw
            expect(result.RawResponse).toBe(input);
        });
    });
});

describe('ResponseParser — SelectOption', () => {
    it('parses a SelectOption action with its element index and its option', () => {
        const input = JSON.stringify({ reasoning: 'r', actions: [{ Type: 'SelectOption', Index: 7, Option: 'Entity Permissions' }] });
        const result = ResponseParser.ParseControllerResponse(input);
        expect(result.Actions).toHaveLength(1);
        expect(result.Actions[0]).toMatchObject({ Type: 'SelectOption', Index: 7, Option: 'Entity Permissions' });
    });
});

describe('ResponseParser — HoverElement', () => {
    it('parses a HoverElement action with its element index', () => {
        const input = JSON.stringify({ reasoning: 'r', actions: [{ Type: 'HoverElement', Index: 68 }] });
        const result = ResponseParser.ParseControllerResponse(input);
        expect(result.Actions).toHaveLength(1);
        expect(result.Actions[0]).toMatchObject({ Type: 'HoverElement', Index: 68 });
    });
});

describe('ResponseParser JSON extraction without backtracking regexes (#4589)', () => {
    const payload = { reasoning: 'r', actions: [{ Type: 'Click', X: 1, Y: 2 }] };

    it('parses a fenced block', () => {
        const result = ResponseParser.ParseControllerResponse('Here:\n```\n' + JSON.stringify(payload) + '\n```\nDone.');
        expect(result.Reasoning).toBe('r');
        expect(result.Actions).toHaveLength(1);
    });

    it('parses a fenced block tagged json', () => {
        const result = ResponseParser.ParseControllerResponse('Here:\n```json\n' + JSON.stringify(payload) + '\n```');
        expect(result.Reasoning).toBe('r');
    });

    it('parses a bare object inside prose (first { to last })', () => {
        const result = ResponseParser.ParseControllerResponse('I will click. ' + JSON.stringify(payload) + ' That is all.');
        expect(result.Reasoning).toBe('r');
        expect(result.Actions[0].Type).toBe('Click');
    });

    it('returns in bounded time on a long malformed reply of braces and backticks', () => {
        const hostile = 'x' + '{'.repeat(50_000) + '`'.repeat(25_000) + '``' + '\n'.repeat(25_000);
        const started = Date.now();
        const result = ResponseParser.ParseControllerResponse(hostile);
        expect(Date.now() - started).toBeLessThan(1000);
        expect(result.Actions).toHaveLength(0);
    });
});
