# @memberjunction/predictive-studio-sidecar

## 6.2.9

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.9

## 6.2.8

### Patch Changes

- 64cd11b: Security: the Predictive Studio sidecar now installs `lightgbm` 4.6.0 instead of 4.3.0, which fixes CVE-2024-43598.
  - @memberjunction/predictive-studio-core@6.2.8

## 6.2.7

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.7

## 6.2.6

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.6

## 6.2.5

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.5

## 6.2.4

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.4

## 6.2.3

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.3

## 6.2.2

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.2

## 6.2.1

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.1

## 6.2.0

### Minor Changes

- ff73341: Add the Predictive Studio planted-truth test suite (`packages/AI/PredictiveStudio/TruthSuite`: the datasets and the harness that loads and scores them) and Phase-0 containment safeguards. The containment gates are MJ Tests run with `mj test suite "Predictive Studio Gates — Containment"`. Containment fixes: uncapped default row reads for training and filter-scoped scoring, lifecycle status gates and dry-run isolation for model scoring, typed refusal codes the gates assert on, a feature-importance kind that decides which model drivers may be shown, polarity-aware risk bands and non-causal driver copy across UI and prompt templates, seeded, reproducible training (a fixed random state; the truth-suite sidecar also pins one thread for its determinism gate) and honest out-of-sample validation metrics (`kfold`/`holdout`), refusal of no-effect `AsOfStrategy` configurations, withholding of non-origin-split time-series forecasts, majority-class baseline enforcement on imbalanced classifiers, disabling the Run Experiment Session action, and keeping the maintenance job disabled, since nothing runs either yet.

  Note: Pre-existing models trained with locked holdout explicitly disabled (`LockedHoldoutFraction = 0`) or graded on accuracy alone (without `AUC` or a recorded `BaselineAccuracy`) will display as unmeasured until retrained. Existing models' global driver lists stay hidden until retrained, because a model with no stored feature-importance kind has its drivers hidden.

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [80905a1]
- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ff73341]
  - @memberjunction/predictive-studio-core@6.2.0

## 6.2.0-edge.8

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- ff73341: Add the Predictive Studio planted-truth test suite (`packages/AI/PredictiveStudio/TruthSuite`: the datasets and the harness that loads and scores them) and Phase-0 containment safeguards. The containment gates are MJ Tests run with `mj test suite "Predictive Studio Gates — Containment"`. Containment fixes: uncapped default row reads for training and filter-scoped scoring, lifecycle status gates and dry-run isolation for model scoring, typed refusal codes the gates assert on, a feature-importance kind that decides which model drivers may be shown, polarity-aware risk bands and non-causal driver copy across UI and prompt templates, seeded, reproducible training (a fixed random state; the truth-suite sidecar also pins one thread for its determinism gate) and honest out-of-sample validation metrics (`kfold`/`holdout`), refusal of no-effect `AsOfStrategy` configurations, withholding of non-origin-split time-series forecasts, majority-class baseline enforcement on imbalanced classifiers, disabling the Run Experiment Session action, and keeping the maintenance job disabled, since nothing runs either yet.

  Note: Pre-existing models trained with locked holdout explicitly disabled (`LockedHoldoutFraction = 0`) or graded on accuracy alone (without `AUC` or a recorded `BaselineAccuracy`) will display as unmeasured until retrained. Existing models' global driver lists stay hidden until retrained, because a model with no stored feature-importance kind has its drivers hidden.

### Patch Changes

- Updated dependencies [ff73341]
  - @memberjunction/predictive-studio-core@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- @memberjunction/predictive-studio-core@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

- Updated dependencies [80905a1]
  - @memberjunction/predictive-studio-core@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- Updated dependencies [a17a228]
- Updated dependencies [6e6e3f1]
  - @memberjunction/predictive-studio-core@6.2.0-edge.0

## 6.1.0

### Patch Changes

- aba12ff: Predictive Studio sidecar: model artifacts are deserialized through a restricted unpickler.

  joblib is pickle underneath, and pickle resolves and calls importable callables while loading, so a crafted artifact submitted to `/predict` (or written to wherever artifacts are stored) could execute code in the sidecar process (CWE-502, CodeQL py/unsafe-deserialization). The loader now resolves only an exact list of the globals the sidecar's own estimators need (scikit-learn, NumPy, XGBoost and LightGBM classes plus a few reconstructors; nothing that takes a path, URL or code string), routes the element pickle of object-dtype arrays through the same restricted loader (joblib's array wrapper otherwise used a bare `pickle.load` that bypassed the guard), and reports every refusal or malformed payload as a client error (400) instead of a 500. Existing stored artifacts, including compressed ones, load unchanged.
  - @memberjunction/predictive-studio-core@6.1.0

## 6.1.0-edge.7

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- aba12ff: Predictive Studio sidecar: model artifacts are deserialized through a restricted unpickler.

  joblib is pickle underneath, and pickle resolves and calls importable callables while loading, so a crafted artifact submitted to `/predict` (or written to wherever artifacts are stored) could execute code in the sidecar process (CWE-502, CodeQL py/unsafe-deserialization). The loader now resolves only an exact list of the globals the sidecar's own estimators need (scikit-learn, NumPy, XGBoost and LightGBM classes plus a few reconstructors; nothing that takes a path, URL or code string), routes the element pickle of object-dtype arrays through the same restricted loader (joblib's array wrapper otherwise used a bare `pickle.load` that bypassed the guard), and reports every refusal or malformed payload as a client error (400) instead of a 500. Existing stored artifacts, including compressed ones, load unchanged.
  - @memberjunction/predictive-studio-core@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- @memberjunction/predictive-studio-core@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/predictive-studio-core@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.51.0

## 5.50.0

### Patch Changes

- Updated dependencies [dd04a24]
  - @memberjunction/predictive-studio-core@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [b52ffa8]
  - @memberjunction/predictive-studio-core@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.48.0

## 5.47.0

### Minor Changes

- 46a06ac: Predictive Studio phase 2: per-record prediction contributions, as-of scoring fix, Studio UX overhaul.
  - **Per-record prediction contributions (P1-5)**: sidecar `/predict` returns the signed top feature drivers behind each row's prediction for linear models (`coef_ · transformed value` — exact and cheap; tree/ensemble models return none and callers fall back to global feature importance). Typed end-to-end via the new `PredictionContribution` in the shared sidecar contract.
  - **Fix — as-of column now covered by the anti-skew hydration guard**: `AsOfStrategy` `column` mode reads its cutoff date off each record, but the required-columns set only tracked feature columns + target, so a scoring scope's narrow projection that dropped the date column failed every record at `resolveAsOfDate` (live repro: 0/6747, circuit breaker). The as-of column is now hydrated and hard-asserted exactly like a feature column; two regression tests added.
  - **Studio UX**: purged all `//` comments from PS SCSS (this package embeds raw SCSS, so `//` comments reach the browser as invalid CSS and silently eat the next rule — root cause of the pipeline-pill layout breakage); Training Pipelines and Model Registry columns now scroll independently via fill-mode content hosts; Models door gains the missing `[Flex]` page body; hero card flattened to standard surface tokens; Predictions door gains business-predictions/at-risk view-models, agent context, and copilot view-models.
  - **Docs**: `plans/predictive-studio-guardrails.md` records 8 field-tested guardrail gaps (G1–G8) with proposed fixes; G8 (the as-of hydration gap) ships fixed here.

### Patch Changes

- Updated dependencies [46a06ac]
  - @memberjunction/predictive-studio-core@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/predictive-studio-core@5.45.1

## 5.45.0

### Patch Changes

- @memberjunction/predictive-studio-core@5.45.0

## 5.44.0

### Patch Changes

- Updated dependencies [18b5bf0]
  - @memberjunction/predictive-studio-core@5.44.0
