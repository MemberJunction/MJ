---
"@memberjunction/actions": patch
---

`ActionEngineServer` resolves an action's class by `DriverClass`, then by `Name`. Core actions such as Delay (`__Delay`) and CSV Parser (`__CSVParser`) register by name only, so keying on `DriverClass` alone left them unrunnable on every host ("Could not find a class for action Delay").
