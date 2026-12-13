---
"@memberjunction/react-linter": patch
---

Type inference resolves a variable in the scope where it is read instead of taking the type of any same-named variable elsewhere in the component, so `const m = Number(mStr); m - 1` is no longer flagged as arithmetic on an object because another function declares `const m = {...}`. String-method checks respect `typeof` guards (including a ternary's test), a state setter called with a functional updater no longer types the state as a function, a later write of another type widens a variable's type, and `for...of` / `for...in` variables are unknown. Backport of 3ee4afcf33 from #6362.
