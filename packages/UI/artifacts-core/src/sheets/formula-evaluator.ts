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

const MAX_EVAL_DEPTH = 64; // Recursion cap guarding against circular or pathological formula chains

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
        const sheet = sheetById.get(nr.SheetID.toLowerCase());
        if (sheet) {
            namedRangeMap.set(nr.Name.toLowerCase(), { Sheet: sheet, Range: nr.Range });
        }
    }

    const cache = new Map<string, EvalValue>();
    const visiting = new Set<string>();

    const evalCell = (sheet: ArtifactWorksheetModel, addr: string, depth: number): EvalValue => {
        const upper = addr.toUpperCase();
        const key = `${sheet.SheetID}::${upper}`;
        if (cache.has(key)) {
            return cache.get(key) ?? null;
        }
        if (visiting.has(key) || depth > MAX_EVAL_DEPTH) {
            return makeError('#REF!');
        }
        const cell = sheet.Cells[upper];
        if (!cell) {
            cache.set(key, null);
            return null;
        }
        const formula = cell.Formula?.trim();
        if (!formula || !formula.startsWith('=')) {
            const val = cell.Value ?? null;
            cache.set(key, val);
            return val;
        }
        // Preserve precomputed values for MJ server/live functions (=MJ.QUERY, =MJ.VIEW, etc.)
        if (/^=\s*MJ\./i.test(formula)) {
            const preserved = cell.ComputedValue !== undefined ? cell.ComputedValue : cell.Value ?? null;
            cache.set(key, preserved);
            return preserved;
        }

        visiting.add(key);
        const result = evaluateExpression(formula.slice(1).trim(), sheet, depth + 1);
        visiting.delete(key);
        cache.set(key, result);
        return result;
    };

    const resolveRangeValues = (rawRef: string, currentSheet: ArtifactWorksheetModel, depth: number): EvalValue[] => {
        const trimmed = rawRef.trim();
        const named = namedRangeMap.get(trimmed.toLowerCase());
        if (named) {
            return ExpandRangeAddresses(named.Range).map((a) => evalCell(named.Sheet, a, depth + 1));
        }

        let targetSheet = currentSheet;
        let rangePart = trimmed;
        const bangIdx = trimmed.indexOf('!');
        if (bangIdx > 0) {
            const rawSheetName = trimmed.slice(0, bangIdx).replace(/^'|'$/g, '').trim().toLowerCase();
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
            return addresses.map((a) => evalCell(targetSheet, a, depth + 1));
        }

        const single = ParseCellAddress(rangePart);
        if (single) {
            return [evalCell(targetSheet, single.Address, depth + 1)];
        }
        return [evaluateExpression(trimmed, currentSheet, depth + 1)];
    };

    const evaluateExpression = (expr: string, sheet: ArtifactWorksheetModel, depth: number): EvalValue => {
        if (depth > MAX_EVAL_DEPTH) {
            return makeError('#CALC!');
        }
        const trimmed = expr.trim();
        if (!trimmed) {
            return null;
        }

        // Unwrap balanced outer parentheses
        if (trimmed.startsWith('(') && trimmed.endsWith(')') && isBalancedParenPair(trimmed)) {
            return evaluateExpression(trimmed.slice(1, -1), sheet, depth + 1);
        }

        // Comparisons (lowest precedence)
        const cmp = splitTopLevelComparison(trimmed);
        if (cmp) {
            const left = evaluateExpression(cmp.Left, sheet, depth + 1);
            if (isError(left)) return left;
            const right = evaluateExpression(cmp.Right, sheet, depth + 1);
            if (isError(right)) return right;
            return compareValues(left, right, cmp.Op);
        }

        // Addition / Subtraction / String concat (&)
        const add = splitTopLevelBinary(trimmed, ['+', '-', '&']);
        if (add) {
            if (add.Left.trim() === '' && (add.Op === '+' || add.Op === '-')) {
                const rhs = evaluateExpression(add.Right, sheet, depth + 1);
                if (isError(rhs)) return rhs;
                const num = toNumber(rhs);
                if (num === null) return makeError('#VALUE!');
                return add.Op === '-' ? -num : num;
            }
            const left = evaluateExpression(add.Left, sheet, depth + 1);
            if (isError(left)) return left;
            const right = evaluateExpression(add.Right, sheet, depth + 1);
            if (isError(right)) return right;
            if (add.Op === '&') {
                return `${left ?? ''}${right ?? ''}`;
            }
            const lNum = toNumber(left);
            const rNum = toNumber(right);
            if (lNum === null || rNum === null) return makeError('#VALUE!');
            return add.Op === '+' ? lNum + rNum : lNum - rNum;
        }

        // Multiplication / Division
        const mul = splitTopLevelBinary(trimmed, ['*', '/']);
        if (mul) {
            const left = evaluateExpression(mul.Left, sheet, depth + 1);
            if (isError(left)) return left;
            const right = evaluateExpression(mul.Right, sheet, depth + 1);
            if (isError(right)) return right;
            const lNum = toNumber(left);
            const rNum = toNumber(right);
            if (lNum === null || rNum === null) return makeError('#VALUE!');
            if (mul.Op === '/') {
                if (rNum === 0) return makeError('#DIV/0!');
                return lNum / rNum;
            }
            return lNum * rNum;
        }

        // Exponentiation
        const pow = splitTopLevelBinary(trimmed, ['^']);
        if (pow) {
            const left = evaluateExpression(pow.Left, sheet, depth + 1);
            if (isError(left)) return left;
            const right = evaluateExpression(pow.Right, sheet, depth + 1);
            if (isError(right)) return right;
            const lNum = toNumber(left);
            const rNum = toNumber(right);
            if (lNum === null || rNum === null) return makeError('#VALUE!');
            return lNum ** rNum;
        }

        // String literal
        if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
            return trimmed.slice(1, -1).replace(/""/g, '"');
        }

        // Boolean literal
        if (trimmed.toUpperCase() === 'TRUE') return true;
        if (trimmed.toUpperCase() === 'FALSE') return false;

        // Number literal
        if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
            return Number(trimmed);
        }

        // Function call
        const fnMatch = /^([A-Za-z_][A-Za-z0-9_.]*)\(([\s\S]*)\)$/.exec(trimmed);
        if (fnMatch) {
            const fnName = fnMatch[1].toUpperCase();
            const rawArgs = splitTopLevelArgs(fnMatch[2]);
            return evaluateFunction(fnName, rawArgs, sheet, depth + 1);
        }

        // Cross-sheet or local cell reference / named range
        const vals = resolveRangeValues(trimmed, sheet, depth + 1);
        if (vals.length === 1) {
            return vals[0];
        }
        return makeError('#NAME?');
    };

    const evaluateFunction = (
        fnName: string,
        rawArgs: string[],
        sheet: ArtifactWorksheetModel,
        depth: number,
    ): EvalValue => {
        const collectNumeric = (): number[] | EvalError => {
            const nums: number[] = [];
            for (const arg of rawArgs) {
                for (const val of resolveRangeValues(arg, sheet, depth + 1)) {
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
                    for (const val of resolveRangeValues(arg, sheet, depth + 1)) {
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
                const cond = evaluateExpression(rawArgs[0], sheet, depth + 1);
                if (isError(cond)) return cond;
                const truthy = typeof cond === 'boolean' ? cond : typeof cond === 'number' ? cond !== 0 : Boolean(cond);
                if (truthy) {
                    return evaluateExpression(rawArgs[1], sheet, depth + 1);
                }
                return rawArgs[2] !== undefined ? evaluateExpression(rawArgs[2], sheet, depth + 1) : false;
            }
            case 'ABS': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, depth + 1);
                if (isError(val)) return val;
                const num = toNumber(val);
                return num === null ? makeError('#VALUE!') : Math.abs(num);
            }
            case 'ROUND': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, depth + 1);
                if (isError(val)) return val;
                const digitsVal = rawArgs[1] ? evaluateExpression(rawArgs[1], sheet, depth + 1) : 0;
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
                    for (const val of resolveRangeValues(arg, sheet, depth + 1)) {
                        if (isError(val)) return val;
                        if (val !== null && val !== undefined) parts.push(String(val));
                    }
                }
                return parts.join('');
            }
            case 'LEN': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, depth + 1);
                if (isError(val)) return val;
                return val === null || val === undefined ? 0 : String(val).length;
            }
            case 'UPPER': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, depth + 1);
                if (isError(val)) return val;
                return val === null || val === undefined ? '' : String(val).toUpperCase();
            }
            case 'LOWER': {
                const val = evaluateExpression(rawArgs[0] ?? '', sheet, depth + 1);
                if (isError(val)) return val;
                return val === null || val === undefined ? '' : String(val).toLowerCase();
            }
            default:
                return makeError('#NAME?');
        }
    };

    for (const sheet of cloned.Worksheets) {
        for (const [addr, cell] of Object.entries(sheet.Cells)) {
            if (!cell.Formula || !cell.Formula.trim().startsWith('=')) {
                continue;
            }
            const res = evalCell(sheet, addr, 0);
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

function isBalancedParenPair(expr: string): boolean {
    let depth = 0;
    let inQuotes = false;
    for (let i = 0; i < expr.length; i += 1) {
        const ch = expr[i];
        if (ch === '"') {
            inQuotes = !inQuotes;
        } else if (!inQuotes) {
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
    let inQuotes = false;
    for (let i = 0; i < expr.length; i += 1) {
        const ch = expr[i];
        if (ch === '"') {
            inQuotes = !inQuotes;
            continue;
        }
        if (inQuotes) continue;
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
    let inQuotes = false;
    for (let i = expr.length - 1; i >= 0; i -= 1) {
        const ch = expr[i];
        if (ch === '"') {
            inQuotes = !inQuotes;
            continue;
        }
        if (inQuotes) continue;
        if (ch === ')') depth += 1;
        else if (ch === '(') depth -= 1;
        else if (depth === 0 && operators.includes(ch)) {
            // Skip unary +/- immediately following another operator
            const prev = expr.slice(0, i).trim();
            if ((ch === '+' || ch === '-') && prev.length > 0 && /[+\-*/^(&,<>!=]$/.test(prev)) {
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
    let inQuotes = false;
    for (let i = 0; i < argStr.length; i += 1) {
        const ch = argStr[i];
        if (ch === '"') {
            inQuotes = !inQuotes;
            current += ch;
        } else if (!inQuotes) {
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
