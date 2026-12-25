/**
 * Pure L0 spreadsheet formula evaluator for MJ Sheets.
 *
 * Supports standard Excel/Sheets expressions (`SUM`, `AVERAGE`/`AVG`, `MIN`, `MAX`, `COUNT`,
 * `COUNTA`, `IF`, `ROUND`, `ABS`, `CONCAT`, `LEN`, `UPPER`, `LOWER`, arithmetic `+ - * / ^`,
 * comparisons `= <> < <= > >=`, cell references `B2`, range references `A1:C5`, named ranges,
 * and cross-sheet `SheetName!A1` references) with cycle detection and preservation of precomputed
 * `=MJ.*` live-data function values.
 */

import {
    ExpandRangeAddresses,
    FormatSheetCellValue,
    ParseCellAddress,
    type ArtifactSheetCellSpec,
    type ArtifactSheetCellValue,
    type ArtifactWorkbookModel,
    type ArtifactWorksheetModel,
} from './sheet-model.js';

const MAX_CELL_HOPS = 512; // Maximum cell-to-cell dependency chain hops permitted during evaluation
const MAX_EXPR_DEPTH = 64; // Maximum nested expression depth within a single cell formula
const MAX_FORMULA_LENGTH = 8_192; // Formula text cap preventing pathological multi-kilobyte parser stalls
const MAX_TOTAL_DEPENDENCY_EDGES = 50_000; // Workbook-wide dependency graph edge cap preventing named-range expansion DoS

type EvalValue = ArtifactSheetCellValue | EvalError;

interface EvalError {
    readonly IsError: true;
    readonly Code: string;
}

function makeError(code: string): EvalError {
    return { IsError: true, Code: code };
}

function isError(v: EvalValue): v is EvalError {
    return v !== null && typeof v === 'object' && 'IsError' in v && v.IsError === true;
}

/**
 * Evaluates all formulas in `workbook` (returning a cloned workbook with refreshed `ComputedValue`,
 * `DisplayValue`, and `ErrorMessage` fields on every formula cell).
 */
export function EvaluateWorkbookFormulas(workbook: ArtifactWorkbookModel): ArtifactWorkbookModel {
    const cloned: ArtifactWorkbookModel = {
        ...workbook,
        Worksheets: workbook.Worksheets.map((sheet) => ({
            ...sheet,
            Cells: Object.fromEntries(
                Object.entries(sheet.Cells).map(([addr, cell]) => [addr.toUpperCase(), { ...cell }]),
            ),
        })),
    };

    const sheetByName = new Map<string, ArtifactWorksheetModel>();
    const sheetById = new Map<string, ArtifactWorksheetModel>();
    for (const sheet of cloned.Worksheets) {
        sheetByName.set(sheet.Name.toLowerCase(), sheet);
        sheetById.set(sheet.SheetID.toLowerCase(), sheet);
    }

    const namedRangeMap = new Map<string, { Sheet: ArtifactWorksheetModel; Range: string }>();
    for (const nr of cloned.NamedRanges ?? []) {
        if (typeof nr?.SheetID !== 'string' || typeof nr?.Name !== 'string' || typeof nr?.Range !== 'string') {
            continue;
        }
        const sheet = sheetById.get(nr.SheetID.toLowerCase());
        if (sheet) {
            namedRangeMap.set(nr.Name.toLowerCase(), { Sheet: sheet, Range: nr.Range });
        }
    }

    const cache = new Map<string, EvalValue>();
    const visiting = new Set<string>();

    const evalCell = (sheet: ArtifactWorksheetModel, addr: string, cellHops: number): EvalValue => {
        const upper = addr.toUpperCase();
        const key = `${sheet.SheetID}::${upper}`;
        if (cache.has(key)) {
            return cache.get(key) ?? null;
        }
        if (visiting.has(key)) {
            return makeError('#CIRC!');
        }
        if (cellHops > MAX_CELL_HOPS) {
            // Never cache depth-limit errors so independent evaluation from another order can succeed (H4)
            return makeError('#CALC!');
        }
        const cell = sheet.Cells[upper];
        if (!cell) {
            cache.set(key, null);
            return null;
        }
        const formula = typeof cell.Formula === 'string' ? cell.Formula.trim() : '';
        if (!formula || !formula.startsWith('=')) {
            const val = cell.Value ?? null;
            cache.set(key, val);
            return val;
        }
        if (formula.length > MAX_FORMULA_LENGTH) {
            return makeError('#VALUE!');
        }
        // Preserve precomputed values for MJ server/live functions (=MJ.QUERY, =MJ.VIEW, etc.)
        if (/^=\s*MJ\./i.test(formula)) {
            const preserved = cell.ComputedValue !== undefined ? cell.ComputedValue : cell.Value ?? null;
            cache.set(key, preserved);
            return preserved;
        }

        visiting.add(key);
        const result = evaluateExpression(formula.slice(1).trim(), sheet, cellHops + 1, 0);
        visiting.delete(key);
        if (!isError(result) || result.Code !== '#CALC!') {
            cache.set(key, result);
        }
        return result;
    };

    const resolveRangeValues = (
        rawRef: string,
        currentSheet: ArtifactWorksheetModel,
        cellHops: number,
        exprDepth: number,
        allowExprFallback: boolean,
    ): EvalValue[] => {
        const trimmed = rawRef.trim();
        const named = namedRangeMap.get(trimmed.toLowerCase());
        if (named) {
            return ExpandRangeAddresses(named.Range).map((a) => evalCell(named.Sheet, a, cellHops));
        }

        // Function arguments that are expressions, nested calls (e.g. `COUNT(D2:D4)`), or quoted
        // literals containing `:` / `!` must evaluate as expressions instead of bare range refs.
        if (allowExprFallback && !looksLikeCellOrRangeRef(trimmed)) {
            return [evaluateExpression(trimmed, currentSheet, cellHops, exprDepth + 1)];
        }

        let targetSheet = currentSheet;
        let rangePart = trimmed;
        const bangIdx = findUnquotedChar(trimmed, '!');
        if (bangIdx > 0) {
            const rawSheetName = trimmed.slice(0, bangIdx).trim().replace(/^'|'$/g, '').replace(/''/g, "'").trim().toLowerCase();
            const matched = sheetByName.get(rawSheetName);
            if (!matched) {
                return [makeError('#REF!')];
            }
            targetSheet = matched;
            rangePart = trimmed.slice(bangIdx + 1).trim();
        }

        if (rangePart.includes(':')) {
            const addresses = ExpandRangeAddresses(rangePart);
            if (addresses.length === 0) {
                return [makeError('#REF!')];
            }
            return addresses.map((a) => evalCell(targetSheet, a, cellHops));
        }

        const single = ParseCellAddress(rangePart);
        if (single) {
            return [evalCell(targetSheet, single.Address, cellHops)];
        }
        if (allowExprFallback) {
            return [evaluateExpression(trimmed, currentSheet, cellHops, exprDepth + 1)];
        }
        return [makeError('#NAME?')];
    };

    const evaluateExpression = (
        expr: string,
        sheet: ArtifactWorksheetModel,
        cellHops: number,
        exprDepth: number,
    ): EvalValue => {
        if (exprDepth > MAX_EXPR_DEPTH) {
            return makeError('#CALC!');
        }
        const trimmed = expr.trim();
        if (!trimmed) {
            return null;
        }

        // Unwrap balanced outer parentheses
        if (trimmed.startsWith('(') && trimmed.endsWith(')') && isBalancedParenPair(trimmed)) {
            return evaluateExpression(trimmed.slice(1, -1), sheet, cellHops, exprDepth + 1);
        }

        // 1. Comparisons (lowest precedence)
        const cmp = splitTopLevelComparison(trimmed);
        if (cmp) {
            const left = evaluateExpression(cmp.Left, sheet, cellHops, exprDepth + 1);
            if (isError(left)) return left;
            const right = evaluateExpression(cmp.Right, sheet, cellHops, exprDepth + 1);
            if (isError(right)) return right;
            return compareValues(left, right, cmp.Op);
        }

        // 2. String concatenation (&) — iterative chain so 100-term concats stay at depth 1 (M12/Reg#2)
        const concatChain = splitTopLevelBinaryChain(trimmed, ['&']);
        if (concatChain) {
            let acc = '';
            for (const part of concatChain) {
                const v = evaluateExpression(part.Term, sheet, cellHops, exprDepth + 1);
                if (isError(v)) return v;
                acc += `${v ?? ''}`;
            }
            return acc;
        }

        // 3. Binary Addition / Subtraction — iterative chain so =A1+A2+...+A100 stays at depth 1 (Reg#2)
        const addChain = splitTopLevelBinaryChain(trimmed, ['+', '-']);
        if (addChain) {
            let acc = 0;
            for (let i = 0; i < addChain.length; i += 1) {
                const part = addChain[i];
                const v = evaluateExpression(part.Term, sheet, cellHops, exprDepth + 1);
                if (isError(v)) return v;
                const num = toNumber(v);
                if (num === null) return makeError('#VALUE!');
                acc = i === 0 ? num : part.Op === '+' ? acc + num : acc - num;
            }
            return acc;
        }

        // 4. Multiplication / Division — iterative chain
        const mulChain = splitTopLevelBinaryChain(trimmed, ['*', '/']);
        if (mulChain) {
            let acc = 1;
            for (let i = 0; i < mulChain.length; i += 1) {
                const part = mulChain[i];
                const v = evaluateExpression(part.Term, sheet, cellHops, exprDepth + 1);
                if (isError(v)) return v;
                const num = toNumber(v);
                if (num === null) return makeError('#VALUE!');
                if (i === 0) {
                    acc = num;
                } else if (part.Op === '/') {
                    if (num === 0) return makeError('#DIV/0!');
                    acc /= num;
                } else {
                    acc *= num;
                }
            }
            return acc;
        }

        // 5. Exponentiation (^): evaluated before unary prefix so -2^2 === (-2)^2 === 4 (Excel precedence, M12)
        const pow = splitTopLevelBinary(trimmed, ['^']);
        if (pow) {
            const left = evaluateExpression(pow.Left, sheet, cellHops, exprDepth + 1);
            if (isError(left)) return left;
            const right = evaluateExpression(pow.Right, sheet, cellHops, exprDepth + 1);
            if (isError(right)) return right;
            const lNum = toNumber(left);
            const rNum = toNumber(right);
            if (lNum === null || rNum === null) return makeError('#VALUE!');
            return lNum ** rNum;
        }

        // 6. Unary +/- prefix
        if ((trimmed.startsWith('+') || trimmed.startsWith('-')) && trimmed.length > 1) {
            const rhs = evaluateExpression(trimmed.slice(1), sheet, cellHops, exprDepth + 1);
            if (isError(rhs)) return rhs;
            const num = toNumber(rhs);
            if (num === null) return makeError('#VALUE!');
            return trimmed[0] === '-' ? -num : num;
        }

        // String literal
        if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
            return trimmed.slice(1, -1).replace(/""/g, '"');
        }

        // Boolean literal
        if (trimmed.toUpperCase() === 'TRUE') return true;
        if (trimmed.toUpperCase() === 'FALSE') return false;

        // Number literal (supports leading decimal `.5` and scientific notation `1E-5`, M12)
        if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) {
            return Number(trimmed);
        }

        // Function call
        const fnMatch = /^([A-Za-z_][A-Za-z0-9_.]*)\(([\s\S]*)\)$/.exec(trimmed);
        if (fnMatch) {
            const fnName = fnMatch[1].toUpperCase();
            const rawArgs = splitTopLevelArgs(fnMatch[2]);
            return evaluateFunction(fnName, rawArgs, sheet, cellHops, exprDepth + 1);
        }

        // Cross-sheet or local cell reference / named range (unknown identifier -> #NAME?, never self-recurse)
        const vals = resolveRangeValues(trimmed, sheet, cellHops, exprDepth, false);
        if (vals.length === 1) {
            return vals[0];
        }
        return makeError('#NAME?');
    };

    const evaluateFunction = (
        fnName: string,
        rawArgs: string[],
        sheet: ArtifactWorksheetModel,
        cellHops: number,
        exprDepth: number,
    ): EvalValue => {
        const collectNumeric = (): number[] | EvalError => {
            const nums: number[] = [];
            for (const arg of rawArgs) {
                for (const val of resolveRangeValues(arg, sheet, cellHops, exprDepth, true)) {
                    if (isError(val)) return val;
                    if (typeof val === 'number' && Number.isFinite(val)) {
                        nums.push(val);
                    }
                }
            }
            return nums;
        };

        switch (fnName) {
            case 'SUM': {
                const nums = collectNumeric();
                if (!Array.isArray(nums)) return nums;
                return nums.reduce((acc, n) => acc + n, 0);
            }
            case 'AVERAGE':
            case 'AVG': {
                const nums = collectNumeric();
                if (!Array.isArray(nums)) return nums;
                if (nums.length === 0) return makeError('#DIV/0!');
                return nums.reduce((acc, n) => acc + n, 0) / nums.length;
            }
            case 'MIN': {
                const nums = collectNumeric();
                if (!Array.isArray(nums)) return nums;
                return nums.length === 0 ? 0 : Math.min(...nums);
            }
            case 'MAX': {
                const nums = collectNumeric();
                if (!Array.isArray(nums)) return nums;
                return nums.length === 0 ? 0 : Math.max(...nums);
            }
            case 'COUNT': {
                const nums = collectNumeric();
                if (!Array.isArray(nums)) return nums;
                return nums.length;
            }
            case 'COUNTA': {
                let count = 0;
                for (const arg of rawArgs) {
                    for (const val of resolveRangeValues(arg, sheet, cellHops, exprDepth, true)) {
                        if (isError(val)) return val;
                        if (val !== null && val !== undefined && String(val) !== '') {
                            count += 1;
                        }
                    }
                }
                return count;
            }
            case 'IF': {
                if (rawArgs.length < 2) return makeError('#VALUE!');
                const cond = evaluateExpression(rawArgs[0], sheet, cellHops, exprDepth + 1);
                if (isError(cond)) return cond;
                const truthy = typeof cond === 'boolean' ? cond : typeof cond === 'number' ? cond !== 0 : Boolean(cond);
                if (truthy) {
                    return evaluateExpression(rawArgs[1], sheet, cellHops, exprDepth + 1);
                }
                return rawArgs[2] !== undefined ? evaluateExpression(rawArgs[2], sheet, cellHops, exprDepth + 1) : false;
            }
            case 'ABS': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, cellHops, exprDepth + 1);
                if (isError(val)) return val;
                const num = toNumber(val);
                return num === null ? makeError('#VALUE!') : Math.abs(num);
            }
            case 'ROUND': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, cellHops, exprDepth + 1);
                if (isError(val)) return val;
                const digitsVal = rawArgs[1] ? evaluateExpression(rawArgs[1], sheet, cellHops, exprDepth + 1) : 0;
                if (isError(digitsVal)) return digitsVal;
                const num = toNumber(val);
                const digits = toNumber(digitsVal);
                if (num === null || digits === null) return makeError('#VALUE!');
                const factor = 10 ** Math.trunc(digits);
                return Math.round(num * factor) / factor;
            }
            case 'CONCAT':
            case 'CONCATENATE': {
                const parts: string[] = [];
                for (const arg of rawArgs) {
                    for (const val of resolveRangeValues(arg, sheet, cellHops, exprDepth, true)) {
                        if (isError(val)) return val;
                        if (val !== null && val !== undefined) parts.push(String(val));
                    }
                }
                return parts.join('');
            }
            case 'LEN': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, cellHops, exprDepth + 1);
                if (isError(val)) return val;
                return val === null || val === undefined ? 0 : String(val).length;
            }
            case 'UPPER': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, cellHops, exprDepth + 1);
                if (isError(val)) return val;
                return val === null || val === undefined ? '' : String(val).toUpperCase();
            }
            case 'LOWER': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, cellHops, exprDepth + 1);
                if (isError(val)) return val;
                return val === null || val === undefined ? '' : String(val).toLowerCase();
            }
            default:
                return makeError('#NAME?');
        }
    };

    // Build iterative post-order topological schedule over formula cells so arbitrarily long
    // chains in any cell insertion order (e.g. newest-first B100..B1) evaluate bottom-up without
    // hitting recursion depth limits (H4). True cycles remain detected via `visiting` (#CIRC!).
    const cellNodes = new Map<string, { Sheet: ArtifactWorksheetModel; Addr: string }>();
    for (const sheet of cloned.Worksheets) {
        for (const [addr, cell] of Object.entries(sheet.Cells)) {
            if (typeof cell.Formula === 'string' && cell.Formula.trim().startsWith('=')) {
                cellNodes.set(`${sheet.SheetID}::${addr.toUpperCase()}`, { Sheet: sheet, Addr: addr.toUpperCase() });
            }
        }
    }
    const topoOrder: Array<{ Sheet: ArtifactWorksheetModel; Addr: string }> = [];
    const topoState = new Map<string, 1 | 2>(); // 1 = visiting, 2 = done
    const edgeBudget = { Remaining: MAX_TOTAL_DEPENDENCY_EDGES };
    for (const [startKey, startNode] of cellNodes) {
        if (topoState.has(startKey)) continue;
        const stack: Array<{ Key: string; Node: { Sheet: ArtifactWorksheetModel; Addr: string }; Expanded: boolean }> = [
            { Key: startKey, Node: startNode, Expanded: false },
        ];
        while (stack.length > 0) {
            const top = stack[stack.length - 1];
            if (top.Expanded) {
                stack.pop();
                if (topoState.get(top.Key) !== 2) {
                    topoState.set(top.Key, 2);
                    topoOrder.push(top.Node);
                }
                continue;
            }
            if (topoState.get(top.Key) === 2) {
                stack.pop();
                continue;
            }
            topoState.set(top.Key, 1);
            top.Expanded = true;
            const formula = top.Node.Sheet.Cells[top.Node.Addr]?.Formula ?? '';
            const deps =
                edgeBudget.Remaining > 0 && formula.length <= MAX_FORMULA_LENGTH
                    ? extractCellDependencyKeys(formula, top.Node.Sheet, sheetByName, namedRangeMap, edgeBudget)
                    : [];
            for (const depKey of deps) {
                const depNode = cellNodes.get(depKey);
                if (depNode && !topoState.has(depKey)) {
                    stack.push({ Key: depKey, Node: depNode, Expanded: false });
                }
            }
        }
    }

    for (const node of topoOrder) {
        const cell = node.Sheet.Cells[node.Addr];
        if (!cell || typeof cell.Formula !== 'string' || !cell.Formula.trim().startsWith('=')) {
            continue;
        }
        const res = evalCell(node.Sheet, node.Addr, 0);
        if (isError(res)) {
            cell.ComputedValue = null;
            cell.ErrorMessage = res.Code;
            cell.DisplayValue = res.Code;
        } else {
            cell.ComputedValue = res;
            cell.ErrorMessage = null;
            cell.DisplayValue = FormatSheetCellValue(res, cell.Style?.NumberFormat ?? cell.Format);
        }
    }

    return cloned;
}

/** Update a single cell's input (literal or `=` formula) and recalculate the workbook cleanly. */
export function SetWorkbookCellInput(
    workbook: ArtifactWorkbookModel,
    sheetId: string,
    address: string,
    rawInput: string,
): ArtifactWorkbookModel {
    const upperAddr = address.trim().toUpperCase();
    const updated: ArtifactWorkbookModel = {
        ...workbook,
        Worksheets: workbook.Worksheets.map((sheet) => {
            if (sheet.SheetID !== sheetId) {
                return sheet;
            }
            const prev = sheet.Cells[upperAddr] ?? {};
            const trimmed = rawInput.trim();
            const nextCell: ArtifactSheetCellSpec = { ...prev, ErrorMessage: null, DisplayValue: undefined };
            if (trimmed.startsWith('=')) {
                nextCell.Formula = trimmed;
                nextCell.Value = null;
            } else if (trimmed === '') {
                nextCell.Formula = null;
                nextCell.Value = null;
                nextCell.ComputedValue = null;
            } else if (trimmed.toUpperCase() === 'TRUE' || trimmed.toUpperCase() === 'FALSE') {
                nextCell.Formula = null;
                nextCell.Value = trimmed.toUpperCase() === 'TRUE';
                nextCell.ComputedValue = nextCell.Value;
            } else if (!Number.isNaN(Number(trimmed))) {
                nextCell.Formula = null;
                nextCell.Value = Number(trimmed);
                nextCell.ComputedValue = nextCell.Value;
            } else {
                nextCell.Formula = null;
                nextCell.Value = rawInput;
                nextCell.ComputedValue = rawInput;
            }
            return {
                ...sheet,
                Cells: {
                    ...sheet.Cells,
                    [upperAddr]: nextCell,
                },
            };
        }),
    };
    return EvaluateWorkbookFormulas(updated);
}

function toNumber(v: ArtifactSheetCellValue): number | null {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

function compareValues(left: ArtifactSheetCellValue, right: ArtifactSheetCellValue, op: string): boolean {
    const lNum = typeof left === 'number' ? left : null;
    const rNum = typeof right === 'number' ? right : null;
    const cmp =
        lNum !== null && rNum !== null
            ? lNum - rNum
            : String(left ?? '').localeCompare(String(right ?? ''), undefined, { sensitivity: 'accent' });
    switch (op) {
        case '=':
            return cmp === 0;
        case '<>':
        case '!=':
            return cmp !== 0;
        case '<':
            return cmp < 0;
        case '<=':
            return cmp <= 0;
        case '>':
            return cmp > 0;
        case '>=':
            return cmp >= 0;
        default:
            return false;
    }
}

function isIdentStart(ch: string): boolean {
    return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === '$';
}

const CELL_OR_RANGE_TOKEN_RE = /^\$?[A-Za-z]+\$?\d+(?:\s*:\s*\$?[A-Za-z0-9$]+)?$/;
const SHEET_PREFIX_RE = /^(?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.\s-]*)$/;

function looksLikeCellOrRangeRef(trimmed: string): boolean {
    if (!trimmed || trimmed.startsWith('"') || trimmed.includes('(') || trimmed.includes(')')) {
        return false;
    }
    const bangIdx = findUnquotedChar(trimmed, '!');
    if (bangIdx > 0) {
        const sheetPart = trimmed.slice(0, bangIdx).trim();
        const refPart = trimmed.slice(bangIdx + 1).trim();
        return SHEET_PREFIX_RE.test(sheetPart) && CELL_OR_RANGE_TOKEN_RE.test(refPart);
    }
    return CELL_OR_RANGE_TOKEN_RE.test(trimmed);
}

function isIdentPart(ch: string): boolean {
    return isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '.';
}

/**
 * Linear O(n) single-pass scanner extracting cell, range, and whole-word named-range dependency keys.
 * Avoids backtracking regexes and substring named-range DoS, respecting `edgeBudget`.
 */
function extractCellDependencyKeys(
    formula: string,
    currentSheet: ArtifactWorksheetModel,
    sheetByName: Map<string, ArtifactWorksheetModel>,
    namedRangeMap: Map<string, { Sheet: ArtifactWorksheetModel; Range: string }>,
    edgeBudget: { Remaining: number },
): string[] {
    const deps: string[] = [];
    const pushRange = (sheet: ArtifactWorksheetModel, range: string): void => {
        if (edgeBudget.Remaining <= 0) return;
        if (range.includes(':')) {
            for (const addr of ExpandRangeAddresses(range)) {
                if (edgeBudget.Remaining <= 0) break;
                deps.push(`${sheet.SheetID}::${addr}`);
                edgeBudget.Remaining -= 1;
            }
        } else {
            const parsed = ParseCellAddress(range);
            if (parsed) {
                deps.push(`${sheet.SheetID}::${parsed.Address}`);
                edgeBudget.Remaining -= 1;
            }
        }
    };

    const len = formula.length;
    let i = 0;
    while (i < len && edgeBudget.Remaining > 0) {
        const ch = formula[i];
        // Skip double-quoted string literals
        if (ch === '"') {
            i += 1;
            while (i < len) {
                if (formula[i] === '"') {
                    if (formula[i + 1] === '"') {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }

        // Single-quoted cross-sheet reference: 'Sheet Name'!A1[:B5]
        if (ch === "'") {
            let j = i + 1;
            let sheetName = '';
            while (j < len) {
                if (formula[j] === "'") {
                    if (formula[j + 1] === "'") {
                        sheetName += "'";
                        j += 2;
                        continue;
                    }
                    j += 1;
                    break;
                }
                sheetName += formula[j];
                j += 1;
            }
            if (formula[j] === '!') {
                j += 1;
                const refStart = j;
                while (j < len && (isIdentPart(formula[j]) || formula[j] === ':')) {
                    j += 1;
                }
                const targetSheet = sheetByName.get(sheetName.trim().toLowerCase());
                if (targetSheet && j > refStart) {
                    pushRange(targetSheet, formula.slice(refStart, j));
                }
                i = j;
                continue;
            }
            i = j;
            continue;
        }

        // Identifier / cell reference / unquoted cross-sheet reference / whole-word named range
        if (isIdentStart(ch)) {
            const start = i;
            let j = i + 1;
            while (j < len && isIdentPart(formula[j])) {
                j += 1;
            }
            const token = formula.slice(start, j);

            // Unquoted sheet ref: SheetName!A1[:B5]
            if (formula[j] === '!') {
                j += 1;
                const refStart = j;
                while (j < len && (isIdentPart(formula[j]) || formula[j] === ':')) {
                    j += 1;
                }
                const targetSheet = sheetByName.get(token.trim().toLowerCase());
                if (targetSheet && j > refStart) {
                    pushRange(targetSheet, formula.slice(refStart, j));
                }
                i = j;
                continue;
            }

            // Skip function names followed immediately by '('
            if (formula[j] === '(') {
                i = j + 1;
                continue;
            }

            // Range ref: A1:B5
            if (formula[j] === ':') {
                j += 1;
                while (j < len && isIdentPart(formula[j])) {
                    j += 1;
                }
                pushRange(currentSheet, formula.slice(start, j));
                i = j;
                continue;
            }

            // Whole-word exact named range lookup (NEVER substring match!)
            const named = namedRangeMap.get(token.toLowerCase());
            if (named) {
                pushRange(named.Sheet, named.Range);
            } else {
                const parsed = ParseCellAddress(token);
                if (parsed) {
                    deps.push(`${currentSheet.SheetID}::${parsed.Address}`);
                    edgeBudget.Remaining -= 1;
                }
            }
            i = j;
            continue;
        }

        i += 1;
    }

    return deps;
}

/**
 * Splits all top-level same-precedence binary operators left-to-right into a flat term chain
 * so wide expressions like `=A1+A2+...+A100` evaluate iteratively at constant expression depth.
 */
function splitTopLevelBinaryChain(
    expr: string,
    operators: readonly string[],
): Array<{ Op: string; Term: string }> | null {
    let depth = 0;
    let inDouble = false;
    let inSingle = false;
    const splitPoints: Array<{ Index: number; Op: string }> = [];

    for (let i = 0; i < expr.length; i += 1) {
        const ch = expr[i];
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
            continue;
        }
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            continue;
        }
        if (inDouble || inSingle) continue;
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        else if (depth === 0 && operators.includes(ch)) {
            const prev = expr.slice(0, i).trim();
            if ((ch === '+' || ch === '-') && (prev.length === 0 || /[+\-*/^(&,<>!=]$/.test(prev))) {
                continue;
            }
            if ((ch === '+' || ch === '-') && /(?:\d|\.\d)[eE]$/.test(expr.slice(0, i))) {
                continue;
            }
            splitPoints.push({ Index: i, Op: ch });
        }
    }

    if (splitPoints.length === 0) {
        return null;
    }

    const chain: Array<{ Op: string; Term: string }> = [];
    let cursor = 0;
    let currentOp = '';
    for (const sp of splitPoints) {
        chain.push({ Op: currentOp, Term: expr.slice(cursor, sp.Index) });
        currentOp = sp.Op;
        cursor = sp.Index + 1;
    }
    chain.push({ Op: currentOp, Term: expr.slice(cursor) });
    return chain;
}

function findUnquotedChar(expr: string, target: string): number {
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < expr.length; i += 1) {
        const ch = expr[i];
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
        } else if (ch === "'" && !inDouble) {
            if (inSingle && expr[i + 1] === "'") {
                i += 1;
            } else {
                inSingle = !inSingle;
            }
        } else if (!inDouble && !inSingle && ch === target) {
            return i;
        }
    }
    return -1;
}

function isBalancedParenPair(expr: string): boolean {
    let depth = 0;
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < expr.length; i += 1) {
        const ch = expr[i];
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
        } else if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
        } else if (!inDouble && !inSingle) {
            if (ch === '(') depth += 1;
            else if (ch === ')') {
                depth -= 1;
                if (depth === 0 && i < expr.length - 1) {
                    return false;
                }
            }
        }
    }
    return depth === 0;
}

function splitTopLevelComparison(expr: string): { Left: string; Op: string; Right: string } | null {
    let depth = 0;
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < expr.length; i += 1) {
        const ch = expr[i];
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
            continue;
        }
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            continue;
        }
        if (inDouble || inSingle) continue;
        if (ch === '(') depth += 1;
        else if (ch === ')') depth -= 1;
        else if (depth === 0) {
            const two = expr.slice(i, i + 2);
            if (two === '<=' || two === '>=' || two === '<>' || two === '!=') {
                return { Left: expr.slice(0, i), Op: two, Right: expr.slice(i + 2) };
            }
            if (ch === '=' || ch === '<' || ch === '>') {
                return { Left: expr.slice(0, i), Op: ch, Right: expr.slice(i + 1) };
            }
        }
    }
    return null;
}

function splitTopLevelBinary(
    expr: string,
    operators: readonly string[],
): { Left: string; Op: string; Right: string } | null {
    let depth = 0;
    let inDouble = false;
    let inSingle = false;
    for (let i = expr.length - 1; i >= 0; i -= 1) {
        const ch = expr[i];
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
            continue;
        }
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            continue;
        }
        if (inDouble || inSingle) continue;
        if (ch === ')') depth += 1;
        else if (ch === '(') depth -= 1;
        else if (depth === 0 && operators.includes(ch)) {
            const prev = expr.slice(0, i).trim();
            // Skip unary +/- immediately following another operator or at start of expression
            if ((ch === '+' || ch === '-') && (prev.length === 0 || /[+\-*/^(&,<>!=]$/.test(prev))) {
                continue;
            }
            // Skip +/- inside scientific notation exponents (e.g. 1E-5, 2.5e+3)
            if ((ch === '+' || ch === '-') && /(?:\d|\.\d)[eE]$/.test(expr.slice(0, i))) {
                continue;
            }
            return { Left: expr.slice(0, i), Op: ch, Right: expr.slice(i + 1) };
        }
    }
    return null;
}

function splitTopLevelArgs(argStr: string): string[] {
    if (!argStr.trim()) {
        return [];
    }
    const args: string[] = [];
    let current = '';
    let depth = 0;
    let inDouble = false;
    let inSingle = false;
    for (let i = 0; i < argStr.length; i += 1) {
        const ch = argStr[i];
        if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
            current += ch;
        } else if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            current += ch;
        } else if (!inDouble && !inSingle) {
            if (ch === '(') {
                depth += 1;
                current += ch;
            } else if (ch === ')') {
                depth -= 1;
                current += ch;
            } else if (ch === ',' && depth === 0) {
                args.push(current.trim());
                current = '';
            } else {
                current += ch;
            }
        } else {
            current += ch;
        }
    }
    if (current.trim().length > 0) {
        args.push(current.trim());
    }
    return args;
}
