import { appendFileSync, readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import type {
    CompletionEvidence,
    DispatchReceipt,
    EvidenceItem,
    GuardedObservation,
    IActionController,
    ObservationStamp,
    ProposedEffect,
    TrajectoryEvent,
} from "../contracts/index.js";
import {
    BuildCoreConformanceCases,
    EvaluateCompletionEvidence,
    GuardedStepExecutor,
    InMemoryEffectStore,
    ProjectSafeTrajectoryEvent,
} from "../controls/index.js";
import { SanitizedTrajectoryWriter } from "../diagnostics/SanitizedTrajectoryWriter.js";

describe("Phase 0B · ComputerUse browser-safe contracts & controls", () => {
    it("keeps src/contracts and src/controls free of Node, Playwright, Electron, Chrome, DOM, Angular and MJ entity imports", () => {
        const forbidden = /(from\s+["']node:|from\s+["']playwright|from\s+["']electron|from\s+["']@angular|from\s+["']@memberjunction\/core-entities|from\s+["']pngjs|\bwindow\.|\bdocument\.|\bchrome\.)/;
        const dirs = [
            join(process.cwd(), "src/contracts"),
            join(process.cwd(), "src/controls"),
        ];
        for (const dir of dirs) {
            for (const entry of readdirSync(dir)) {
                if (!entry.endsWith(".ts")) continue;
                const content = readFileSync(join(dir, entry), "utf8");
                expect(content, `${dir}/${entry} must stay browser-safe and runtime-pure`).not.toMatch(forbidden);
            }
        }
    });

    it("passes every shared Core Conformance Fixture through GuardedStepExecutor", async () => {
        const cases = BuildCoreConformanceCases();
        expect(cases.length).toBeGreaterThanOrEqual(10);

        for (const tc of cases) {
            const result = await tc.Run();
            expect(result.Passed, `Conformance case "${tc.Name}" failed: ${result.Detail}`).toBe(true);
        }
    });

    it("blocks duplicate writes after uncertain dispatch and reconciles via fresh read-only observation", async () => {
        let now = 1_000;
        let dispatchCount = 0;
        let obsSeq = 1;
        const events: TrajectoryEvent[] = [];

        const makeStamp = (obsId: string): ObservationStamp => ({
            ObservationID: obsId,
            GoalID: "goal-c17",
            BindingID: "binding-portal-1",
            Generation: 1,
            Target: { Kind: "browser", PageID: "p1", FrameID: "f1", DocumentID: "d1" },
            ObservedAtTick: now,
            ExpiresAtTick: now + 5_000,
        });

        const controller: IActionController<{ readonly Kind: "save" }, GuardedObservation> = {
            async Observe() {
                obsSeq += 1;
                return {
                    Stamp: makeStamp(`obs-${obsSeq}`),
                    Handles: [{ HandleID: "h-save", ObservationID: `obs-${obsSeq}`, Role: "button", Label: "Save" }],
                    ReceiptIDs: ["rcpt-c17-enterprise"],
                };
            },
            async Execute(req: ProposedEffect<{ readonly Kind: "save" }>): Promise<DispatchReceipt> {
                dispatchCount += 1;
                return { Kind: "uncertain", EffectID: req.EffectID, Reason: "reply_dropped" };
            },
        };

        const store = new InMemoryEffectStore(() => now);
        const executor = new GuardedStepExecutor({
            RunID: "run-1",
            GoalID: "goal-c17",
            BindingID: "binding-portal-1",
            Controller: controller,
            EffectStore: store,
            Clock: () => now,
            GetActiveGeneration: () => 1,
            Requirements: [{ RequirementID: "req-save", Kind: "submit_once" }],
            ReconcileUncertainEffect: async (obs): Promise<readonly EvidenceItem[]> => {
                if (obs.ReceiptIDs?.includes("rcpt-c17-enterprise")) {
                    return [{
                        EvidenceID: "ev-1",
                        RequirementID: "req-save",
                        ObservationID: obs.Stamp.ObservationID,
                        Kind: "receipt",
                        Passed: true,
                    }];
                }
                return [];
            },
            Observer: {
                OnEvent: (evt) => events.push(evt),
            },
        });

        const initialObs: GuardedObservation = {
            Stamp: makeStamp("obs-1"),
            Handles: [{ HandleID: "h-save", ObservationID: "obs-1", Role: "button", Label: "Save" }],
        };
        const proposal: ProposedEffect<{ readonly Kind: "save" }> = {
            EffectID: "eff-save-c17",
            AttemptID: "att-1",
            ObservationID: "obs-1",
            TargetHandle: "h-save",
            Action: { Kind: "save" },
            RequirementIDs: ["req-save"],
            Mutating: true,
        };

        const stepResult = await executor.ExecuteStep(initialObs, proposal, new AbortController().signal);
        expect(dispatchCount).toBe(1);
        expect(stepResult.Completion.Status).toBe("verified_done");
        expect(stepResult.Completion.Success).toBe(true);
        expect(stepResult.Completion.EffectState).toBe("confirmed");
        expect(events.some((e) => e.Kind === "reconcile")).toBe(true);

        // Second attempt for the same confirmed effect MUST NOT dispatch a second write
        const secondResult = await executor.ExecuteStep(initialObs, { ...proposal, AttemptID: "att-2" }, new AbortController().signal);
        expect(dispatchCount).toBe(1);
        expect(secondResult.Completion.Status).toBe("verified_done");
    });

    it("EvaluateCompletionEvidence rejects stale, invented, or missing evidence and blocks verified_done on unresolved effects", () => {
        const stale: CompletionEvidence = EvaluateCompletionEvidence({
            GoalID: "g1",
            CurrentObservationID: "obs-2",
            Requirements: [{ RequirementID: "r1", Kind: "ensure_state" }],
            Evidence: [{ EvidenceID: "e1", RequirementID: "r1", ObservationID: "obs-1", Kind: "dom", Passed: true }],
            EffectState: "confirmed",
        });
        expect(stale.Success).toBe(false);
        expect(stale.Status).toBe("unverified_no_change");

        const unresolved: CompletionEvidence = EvaluateCompletionEvidence({
            GoalID: "g1",
            CurrentObservationID: "obs-2",
            Requirements: [{ RequirementID: "r1", Kind: "submit_once" }],
            Evidence: [{ EvidenceID: "e1", RequirementID: "r1", ObservationID: "obs-2", Kind: "receipt", Passed: true }],
            EffectState: "unresolved",
        });
        expect(unresolved.Success).toBe(false);
        expect(unresolved.Status).toBe("ambiguous");

        const alreadySatisfied: CompletionEvidence = EvaluateCompletionEvidence({
            GoalID: "g1",
            CurrentObservationID: "obs-1",
            Requirements: [{ RequirementID: "r1", Kind: "ensure_state" }],
            Evidence: [{ EvidenceID: "e1", RequirementID: "r1", ObservationID: "obs-1", Kind: "record", Passed: true }],
            EffectState: "none",
            MutatingActionsIssued: 0,
        });
        expect(alreadySatisfied.Success).toBe(true);
        if (alreadySatisfied.Status === "verified_done") {
            expect(alreadySatisfied.Outcome).toBe("already_satisfied");
        }
    });

    it("SanitizedTrajectoryWriter writes closed-schema JSONL without canaries and honors ephemeral mode", () => {
        const dir = mkdtempSync(join(tmpdir(), "mj-traj-test-"));
        try {
            const filePath = join(dir, "traj.jsonl");
            const writer = new SanitizedTrajectoryWriter({ Sink: { AppendLine: (line) => appendFileSync(filePath, line, "utf8") }, MaxBytes: 64_000, EphemeralMode: false });
            const projected = ProjectSafeTrajectoryEvent({
                SchemaVersion: 1,
                RunID: "r7",
                Seq: 9,
                Kind: "reconcile",
                EffectID: "e2",
                ObservationID: "o4",
                Reason: "receipt_missing",
                DurationMs: 180,
            });
            writer.Write(projected);
            const raw = readFileSync(filePath, "utf8").trim();
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            expect(parsed).toEqual({
                SchemaVersion: 1,
                RunID: "r7",
                Seq: 9,
                Kind: "reconcile",
                EffectID: "e2",
                ObservationID: "o4",
                Reason: "receipt_missing",
                DurationMs: 180,
            });

            // Ephemeral mode writes nothing
            const ephemeralPath = join(dir, "ephemeral.jsonl");
            const ephemeralWriter = new SanitizedTrajectoryWriter({ Sink: { AppendLine: (line) => appendFileSync(ephemeralPath, line, "utf8") }, EphemeralMode: true });
            ephemeralWriter.Write(projected);
            expect(ephemeralWriter.BytesWritten).toBe(0);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it("atomically rejects concurrent mutating reservations on one binding after overlapping preflight awaits", async () => {
        const now = 1_000;
        const makeStamp = (obsId: string): ObservationStamp => ({
            ObservationID: obsId,
            GoalID: "goal-race",
            BindingID: "binding-race",
            Generation: 1,
            Target: { Kind: "browser", PageID: "p1", FrameID: "f1", DocumentID: "d1" },
            ObservedAtTick: now,
            ExpiresAtTick: now + 5_000,
        });

        const obs: GuardedObservation = {
            Stamp: makeStamp("obs-1"),
            Handles: [{ HandleID: "h-submit", ObservationID: "obs-1", Role: "button", Label: "Submit" }],
        };

        const approvalGates: Array<() => void> = [];
        let activeDispatches = 0;
        let maxConcurrentDispatches = 0;
        let dispatchCount = 0;
        let releaseDispatch!: () => void;
        const dispatchHold = new Promise<void>((resolve) => {
            releaseDispatch = resolve;
        });

        const controller: IActionController<{ readonly Kind: "submit" }, GuardedObservation> = {
            async Observe() {
                return { Stamp: makeStamp("obs-2") };
            },
            async Execute(req): Promise<DispatchReceipt> {
                dispatchCount += 1;
                activeDispatches += 1;
                maxConcurrentDispatches = Math.max(maxConcurrentDispatches, activeDispatches);
                await dispatchHold;
                activeDispatches -= 1;
                return { Kind: "issued", EffectID: req.EffectID, ReceiptID: `rcpt-${req.EffectID}` };
            },
        };

        const store = new InMemoryEffectStore(() => now);
        const executor = new GuardedStepExecutor({
            RunID: "run-race",
            GoalID: "goal-race",
            BindingID: "binding-race",
            Controller: controller,
            EffectStore: store,
            Clock: () => now,
            GetActiveGeneration: () => 1,
            Requirements: [{ RequirementID: "req-1", Kind: "submit_once" }],
            VerifyApproval: async () => {
                await new Promise<void>((resolve) => approvalGates.push(resolve));
                return { Allowed: true };
            },
            EvaluateEvidence: async (o) => [
                {
                    EvidenceID: "ev-1",
                    RequirementID: "req-1",
                    ObservationID: o.Stamp.ObservationID,
                    Kind: "receipt",
                    Passed: true,
                },
            ],
        });

        const p1: ProposedEffect<{ readonly Kind: "submit" }> = {
            EffectID: "eff-1",
            AttemptID: "att-1",
            ObservationID: "obs-1",
            TargetHandle: "h-submit",
            Action: { Kind: "submit" },
            RequirementIDs: ["req-1"],
            Mutating: true,
        };
        const p2: ProposedEffect<{ readonly Kind: "submit" }> = {
            ...p1,
            EffectID: "eff-2",
        };

        const step1Promise = executor.ExecuteStep(obs, p1, new AbortController().signal);
        const step2Promise = executor.ExecuteStep(obs, p2, new AbortController().signal);

        // Wait until both steps have passed HasUnresolvedMutatingEffect and paused in VerifyApproval.
        await Promise.resolve();
        await Promise.resolve();
        expect(approvalGates).toHaveLength(2);

        for (const release of approvalGates) {
            release();
        }
        await Promise.resolve();
        await Promise.resolve();
        releaseDispatch();

        const [r1, r2] = await Promise.all([step1Promise, step2Promise]);
        expect(maxConcurrentDispatches).toBe(1);
        expect(dispatchCount).toBe(1);

        const refused = [r1, r2].filter((r) => r.Receipt.Kind === "refused");
        expect(refused).toHaveLength(1);
        expect(refused[0].Receipt).toEqual({ Kind: "refused", Reason: "unresolved_effect" });

        // Direct InMemoryEffectStore.Reserve check when another effect on the same binding is issuing
        const directStore = new InMemoryEffectStore(() => now);
        const firstRes = await directStore.Reserve({
            EffectID: "e-a",
            AttemptID: "a-1",
            BindingID: "b-1",
            OperationFingerprint: "fp-a",
            State: "issuing",
            Generation: 1,
            UpdatedAtTick: now,
            ExpiresAtTick: now + 1_000,
        });
        expect(firstRes.Reserved).toBe(true);
        const secondRes = await directStore.Reserve({
            EffectID: "e-b",
            AttemptID: "a-1",
            BindingID: "b-1",
            OperationFingerprint: "fp-b",
            State: "issuing",
            Generation: 1,
            UpdatedAtTick: now,
            ExpiresAtTick: now + 1_000,
        });
        expect(secondRes.Reserved).toBe(false);
        expect(secondRes.Conflict).toBe(false);
        expect(secondRes.Existing?.EffectID).toBe("e-a");
    });

    it("refuses dispatch as stale when observation expires during async VerifyApproval, RecordRequiredAudit, or Reserve", async () => {
        const runExpiryScenario = async (expireAt: "approval" | "audit" | "reserve") => {
            let now = 0;
            let dispatchCount = 0;

            const stamp: ObservationStamp = {
                ObservationID: "obs-exp",
                GoalID: "goal-exp",
                BindingID: "binding-exp",
                Generation: 1,
                Target: { Kind: "browser", PageID: "p1", FrameID: "f1", DocumentID: "d1" },
                ObservedAtTick: 0,
                ExpiresAtTick: 100,
            };
            const obs: GuardedObservation = {
                Stamp: stamp,
                Handles: [{ HandleID: "h-1", ObservationID: "obs-exp", Role: "button", Label: "Go" }],
            };
            const proposal: ProposedEffect<{ readonly Kind: "go" }> = {
                EffectID: `eff-${expireAt}`,
                AttemptID: "att-1",
                ObservationID: "obs-exp",
                TargetHandle: "h-1",
                Action: { Kind: "go" },
                RequirementIDs: ["req-1"],
                Mutating: true,
            };

            const baseStore = new InMemoryEffectStore(() => now);
            const wrappedStore = {
                Get: (id: string) => baseStore.Get(id),
                Reserve: async (rec: Parameters<InMemoryEffectStore["Reserve"]>[0]) => {
                    const res = await baseStore.Reserve(rec);
                    if (expireAt === "reserve") {
                        now = 100;
                    }
                    return res;
                },
                Transition: (...args: Parameters<InMemoryEffectStore["Transition"]>) => baseStore.Transition(...args),
                HasUnresolvedMutatingEffect: (b: string) => baseStore.HasUnresolvedMutatingEffect(b),
            };

            const executor = new GuardedStepExecutor({
                RunID: "run-exp",
                GoalID: "goal-exp",
                BindingID: "binding-exp",
                Controller: {
                    Observe: async () => obs,
                    Execute: async (req) => {
                        dispatchCount += 1;
                        return { Kind: "issued", EffectID: req.EffectID };
                    },
                },
                EffectStore: wrappedStore,
                Clock: () => now,
                GetActiveGeneration: () => 1,
                Requirements: [{ RequirementID: "req-1", Kind: "submit_once" }],
                VerifyApproval: async () => {
                    if (expireAt === "approval") {
                        now = 100;
                    }
                    return { Allowed: true };
                },
                RecordRequiredAudit: async () => {
                    if (expireAt === "audit") {
                        now = 100;
                    }
                    return true;
                },
            });

            const result = await executor.ExecuteStep(obs, proposal, new AbortController().signal);
            expect(dispatchCount).toBe(0);
            expect(result.MutatingActionIssued).toBe(false);
            expect(result.Receipt).toEqual({ Kind: "refused", Reason: "stale" });

            const stored = await baseStore.Get(proposal.EffectID);
            if (expireAt === "reserve") {
                expect(stored?.State).toBe("refused");
            } else {
                expect(stored).toBeNull();
            }
        };

        await runExpiryScenario("approval");
        await runExpiryScenario("audit");
        await runExpiryScenario("reserve");
    });
});
