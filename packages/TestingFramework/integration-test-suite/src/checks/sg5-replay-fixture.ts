/**
 * @fileoverview The recorded model output SG5 (IT162) replays, and the checks that keep the replay honest
 * (finding 112).
 *
 * A replay only proves the code around the model if the inputs the code would send today are the inputs
 * the model saw when the recording was made. So before any recorded answer is used:
 * - the repo's prompt template must hash to the fixture's `templateSha256`;
 * - the prompt the production extractor renders for the section today (its own
 *   `ManagedPromptConceptSynthesizer.BuildPromptParams` + the template engine, as `AIPromptRunner` renders it)
 *   must hash to the section's `renderedPromptSha256`.
 * Either mismatch fails the check with "re-record SG5" — the fixture is stale, not the code.
 *
 * The fixture is written only by `rigs/record-sg5-graph-extraction.ts`.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { TemplateEngineServer } from '@memberjunction/templates';
import type { ExtractSectionConceptsRequest } from '@memberjunction/content-pipeline-base';
import { ManagedPromptConceptSynthesizer } from '@memberjunction/content-pipeline';
import { Assert, AssertEqual } from '@memberjunction/testing-integration';

const FIXTURE_REL = join('packages', 'TestingFramework', 'integration-test-suite', 'src', 'checks', 'fixtures', 'sg5-gemini4-hydrogen-replay.json');

/** One recorded section as the recorder writes it (JSON keys, hence camelCase; not exported). */
interface RecordedSg5Section {
    readonly rawText: string;
    readonly promptRunID: string;
    readonly renderedPromptSha256: string;
    readonly costUSD: number;
}

/** The fixture as the recorder writes it (only the fields the replay reads; not exported). */
interface RecordedSg5Fixture {
    readonly model: string;
    readonly effortLevel: string;
    readonly recordedAt: string;
    readonly templatePath: string;
    readonly templateSha256: string;
    readonly sections: Readonly<Record<string, RecordedSg5Section>>;
}

/** A recorded answer, handed to the replay extractor once its prompt is proven current. */
export interface Sg5RecordedAnswer {
    /** The model's raw response text, unedited. */
    readonly RawText: string;
    /** What the recorded call cost, used as the replay's cost (finding 112). */
    readonly CostUSD: number;
}

function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Walks up from the working directory to the repo root (the folder holding the fixture). */
function findRepoRoot(): string {
    let dir = process.cwd();
    for (let i = 0; i < 10; i++) {
        if (existsSync(join(dir, FIXTURE_REL))) {
            return dir;
        }
        dir = join(dir, '..');
    }
    throw new Error(`Could not locate SG5 recorded fixture at ${FIXTURE_REL}`);
}

/**
 * Checks recorded answers against the inputs today's code would send, then hands them out by section.
 */
export class Sg5Replay {
    private constructor(
        private readonly fixture: RecordedSg5Fixture,
        private readonly templateText: string,
        private readonly promptEntity: MJAIPromptEntityExtended,
    ) {}

    /** Loads the fixture and fails if the repo template is not the one the recording rendered. */
    public static async Load(provider: IMetadataProvider, user: UserInfo): Promise<Sg5Replay> {
        const root = findRepoRoot();
        const fixture = JSON.parse(readFileSync(join(root, FIXTURE_REL), 'utf8')) as RecordedSg5Fixture;
        const templateText = readFileSync(join(root, fixture.templatePath), 'utf8');
        AssertEqual(
            sha256(templateText),
            fixture.templateSha256,
            `SG5 fixture is stale: ${fixture.templatePath} no longer matches the template the recording rendered (templateSha256). Re-record SG5 with rigs/record-sg5-graph-extraction.ts`,
        );
        // Only the prompt's identity is read by BuildPromptParams; an unsaved entity carries the right type.
        const prompt = await provider.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', user);
        prompt.Name = 'Graph Concept Extraction';
        return new Sg5Replay(fixture, templateText, prompt);
    }

    /**
     * The recorded section for this request, after proving the prompt the production extractor would send
     * for it today is byte-for-byte the prompt the model answered.
     */
    public async SectionFor(request: ExtractSectionConceptsRequest): Promise<Sg5RecordedAnswer> {
        const recorded = this.fixture.sections[request.Section.SectionID];
        Assert(recorded !== undefined, `Missing recorded response for section '${request.Section.SectionID}' in the ${this.fixture.model} fixture`);
        const params = new ManagedPromptConceptSynthesizer().BuildPromptParams(this.promptEntity, request);
        const rendered = await TemplateEngineServer.Instance.RenderTemplateSimple(this.templateText, params.data, AIPromptRunner.RenderOptions(params));
        Assert(rendered.Success && rendered.Output != null, `Rendering the extraction prompt for section '${request.Section.SectionID}' failed: ${rendered.Message}`);
        AssertEqual(
            sha256(rendered.Output!),
            recorded!.renderedPromptSha256,
            `SG5 fixture is stale: the prompt the extractor renders today for section '${request.Section.SectionID}' differs from the prompt the model answered (renderedPromptSha256). Re-record SG5 with rigs/record-sg5-graph-extraction.ts`,
        );
        return { RawText: recorded!.rawText, CostUSD: recorded!.costUSD };
    }
}
