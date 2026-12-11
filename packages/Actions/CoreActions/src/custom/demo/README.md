# Demo & Reference Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/demo/`)

Self-contained reference implementations useful for testing the Actions framework, onboarding developers, and providing lightweight general-purpose utilities to agents without requiring external API keys.

---

## Action Catalog

| Action Name | Class Name | Key Parameters | Result Codes | Notes |
|---|---|---|---|---|
| `__CalculateExpression` | `CalculateExpressionAction` | `Expression` | `SUCCESS`, `MISSING_PARAMETERS`, `INVALID_EXPRESSION` | Evaluates math expressions via [`SafeMathEvaluator`](../utilities/README.md) — never runs arbitrary JS `eval` |
| `__ColorConverter` | `ColorConverterAction` | `Color` | `SUCCESS`, `MISSING_PARAMETERS`, `INVALID_FORMAT`, `INVALID_VALUES`, `FAILED` | Converts between HEX, RGB, HSL, HSV, standard color names, and complementary colors |
| `__GetStockPrice` | `GetStockPriceAction` | `Ticker` | `SUCCESS`, `MISSING_PARAMETERS`, `INVALID_TICKER`, `FAILED` | Looks up stock price data via public Yahoo Finance proxy (no API key required) |
| `__GetWeather` | `GetWeatherAction` | `Location` or `Latitude` + `Longitude` | `SUCCESS`, `LOCATION_NOT_FOUND`, `MISSING_PARAMETERS`, `FAILED` | Uses Open-Meteo geocoding + `/v1/forecast` API (no API key required) |
| `__TextAnalyzer` | `TextAnalyzerAction` | `Text`, `IncludeWordFrequency` | `SUCCESS`, `MISSING_PARAMETERS`, `FAILED` | Word/character counts, readability scores, and common-word frequency analysis |
| `__UnitConverter` | `UnitConverterAction` | `Value`, `FromUnit`, `ToUnit` | `SUCCESS`, `MISSING_PARAMETERS`, `INVALID_VALUE`, `INCOMPATIBLE_UNITS`, `UNKNOWN_UNIT`, `FAILED` | Length, weight, temperature, volume, area, speed, and time conversions |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: '__CalculateExpression',
    Params: [{ Name: 'Expression', Value: 'sqrt(144) + (25 * 4)' }],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
