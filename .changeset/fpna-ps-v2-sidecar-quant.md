---
"@memberjunction/predictive-studio-core": patch
"@memberjunction/predictive-studio-sidecar": patch
"@memberjunction/predictive-studio": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-react": patch
"@memberjunction/react-runtime": patch
---

Predictive Studio adds `quantile_lgbm`, `quantile_linear`, `damped_holt_winters_ets`, and `fourier_ridge_ar1` as sidecar/core/engine-level drivers, matching the existing series drivers `ar1_const`, `trend_season_ols`, and `trend_season_ar1`. This patch leaves the database catalog rows in `MJ: ML Algorithms` unchanged.

Quantile regression supports conformal calibration, pinball loss, CRPS and a P10–P90 coverage check that accounts for holdout size. The dashboard shows quantile levels and preserves them when editing a unit. Seasonal forecasts support conformal intervals by horizon. The sidecar can also find the smallest joint driver shock that breaches a weekly cash floor.

`ArtifactEmbedFrameComponent` now forwards `QueryParameters` as `ComponentProps` (`{ Parameters, Input }`) when mounting `<mj-react-component>` for `InteractiveComponent` live blocks in MJ Docs and MJ Slides, and `utilities.ops.Execute` routes server-registered remote operations via `IRemoteOperationProvider.RouteOperation` when no local `BaseRemotableOperation` is registered in the browser bundle.
