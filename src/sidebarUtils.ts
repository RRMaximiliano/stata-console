import * as fs from 'fs';
import { isStataMissingToken, parseStrictNumber } from './dataUtils';

export interface StataVariableInfo {
    name: string;
    type: string;
    format: string;
    label: string;
}

export type VariableKind = 'date' | 'string' | 'numeric' | 'other';
export type VariableSortMode = 'order' | 'name' | 'type';

export type StoredResultCategory = 'e_scalars' | 'e_macros' | 'r_scalars' | 'r_macros';

export interface StoredResultItem {
    name: string;
    accessor: string;
    value: string;
    formattedValue: string;
    isScalar: boolean;
}

export interface StoredResultGroup {
    id: StoredResultCategory;
    label: string;
    icon: string;
    items: StoredResultItem[];
}

/** One entry per `_results.tsv` type, in display order. */
const RESULT_GROUPS: readonly { type: string; id: StoredResultCategory; label: string; icon: string; prefix: 'e' | 'r'; isScalar: boolean }[] = [
    { type: 'e', id: 'e_scalars', label: 'e() Scalars', icon: 'symbol-number', prefix: 'e', isScalar: true },
    { type: 'em', id: 'e_macros', label: 'e() Macros', icon: 'symbol-string', prefix: 'e', isScalar: false },
    { type: 'r', id: 'r_scalars', label: 'r() Scalars', icon: 'symbol-number', prefix: 'r', isScalar: true },
    { type: 'rm', id: 'r_macros', label: 'r() Macros', icon: 'symbol-string', prefix: 'r', isScalar: false },
];

export interface TsvParseOptions {
    /**
     * When true and `content` does not end with `\n`, drop the final line
     * because Stata's `file write ... _n` always terminates complete lines with `\n`.
     */
    dropUnterminatedLastLine?: boolean;
}

const NUMERIC_TYPES_RE = /^(?:byte|int|long|float|double)$/i;
// Stata date/time display formats: %tc, %tC, %td, %-td, %tw, %tm, %tq, %th, %ty, %tg, and legacy %d / %-d
const DATE_FORMAT_RE = /^%-?(?:t[cCdwmqhyg]|d)/;

function splitTsvLines(content: string, options?: TsvParseOptions): string[] {
    const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
    if (!clean) {
        return [];
    }
    const endsWithNewline = clean.endsWith('\n') || clean.endsWith('\r');
    const rawLines = clean.split(/\r\n|\n|\r/);
    if (endsWithNewline && rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
        rawLines.pop();
    } else if (!endsWithNewline && options?.dropUnterminatedLastLine && rawLines.length > 0) {
        rawLines.pop();
    }
    return rawLines;
}

/**
 * Parse `_vars.tsv` (`name\ttype\tformat\tlabel`).
 * Tolerates missing/empty files, CRLF, BOM, and truncated mid-write lines without throwing.
 */
export function parseVarsTsv(content: string, options?: TsvParseOptions): StataVariableInfo[] {
    const lines = splitTsvLines(content, options);
    if (lines.length <= 1) {
        return [];
    }

    const headerParts = lines[0].split('\t').map((s) => s.trim().toLowerCase());
    if (headerParts[0] !== 'name') {
        return [];
    }

    const vars: StataVariableInfo[] = [];
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) {
            continue;
        }
        const parts = line.split('\t');
        // Stata writes 4 tab-separated columns: name, type, format, label.
        // Fewer than 4 columns indicates a truncated mid-write line (unless label tab was omitted in manual input with >=3 valid fields).
        if (parts.length < 3) {
            continue;
        }
        const name = (parts[0] || '').trim();
        const type = (parts[1] || '').trim();
        const format = (parts[2] || '').trim();
        const label = parts.slice(3).join('\t').trim();

        if (!name || !type || !format.startsWith('%')) {
            continue;
        }

        vars.push({ name, type, format, label });
    }

    return vars;
}

export function classifyVariableKind(type: string, format: string): VariableKind {
    if (DATE_FORMAT_RE.test(format.trim())) {
        return 'date';
    }
    if (/^str/i.test(type.trim())) {
        return 'string';
    }
    if (NUMERIC_TYPES_RE.test(type.trim())) {
        return 'numeric';
    }
    return 'other';
}

export function filterAndSortVariables(
    variables: readonly StataVariableInfo[],
    filterQuery: string,
    sortMode: VariableSortMode,
): StataVariableInfo[] {
    const q = filterQuery.trim().toLowerCase();
    const filtered = q
        ? variables.filter((v) =>
            v.name.toLowerCase().includes(q) ||
            v.label.toLowerCase().includes(q) ||
            v.type.toLowerCase().includes(q) ||
            v.format.toLowerCase().includes(q))
        : variables.slice();

    if (sortMode === 'name') {
        filtered.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } else if (sortMode === 'type') {
        const rank: Record<VariableKind, number> = { numeric: 0, date: 1, string: 2, other: 3 };
        filtered.sort((a, b) => {
            const diff = rank[classifyVariableKind(a.type, a.format)] - rank[classifyVariableKind(b.type, b.format)];
            if (diff !== 0) {
                return diff;
            }
            return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        });
    }

    return filtered;
}

/**
 * Format a Stata stored result value nicely for sidebar display.
 * Scalars get clean numeric formatting; macros stay untouched text (never coerced via parseFloat).
 */
export function formatStoredResultValue(rawValue: string, isScalar: boolean): string {
    const trimmed = rawValue.trim();
    if (!isScalar) {
        const normalized = trimmed.replace(/\s+/g, ' ');
        return normalized || '(empty)';
    }

    if (trimmed === '') {
        return '(empty)';
    }
    if (isStataMissingToken(trimmed)) {
        return trimmed;
    }

    const num = parseStrictNumber(trimmed);
    if (num === null) {
        return trimmed;
    }
    if (Object.is(num, -0) || num === 0) {
        return '0';
    }

    const abs = Math.abs(num);
    if (abs >= 1e12 || abs < 1e-4) {
        // Compact scientific notation without trailing zeros in mantissa, e.g. 2.345e-8
        const expStr = num.toExponential(4);
        const [mantissa, exponent] = expStr.split('e');
        const cleanMantissa = mantissa.replace(/\.?0+$/, '');
        const cleanExp = exponent.replace(/^\+/, '');
        return `${cleanMantissa}e${cleanExp}`;
    }

    if (Number.isInteger(num)) {
        return num.toLocaleString('en-US');
    }

    // Up to 6 significant digits without insignificant trailing zeros
    const sig = Number(num.toPrecision(6));
    if (Math.abs(sig) >= 1000) {
        const parts = sig.toString().split('.');
        const intPart = Number(parts[0]).toLocaleString('en-US');
        return parts.length > 1 ? `${intPart}.${parts[1]}` : intPart;
    }
    return sig.toString();
}

/**
 * Parse `_results.tsv` (`type\tname\tvalue`, where type is `e`, `em`, `r`, or `rm`)
 * and group into `e() Scalars`, `e() Macros`, `r() Scalars`, and `r() Macros`.
 */
export function parseResultsTsv(content: string, options?: TsvParseOptions): StoredResultGroup[] {
    const lines = splitTsvLines(content, options);
    if (lines.length <= 1) {
        return [];
    }

    const headerParts = lines[0].split('\t').map((s) => s.trim().toLowerCase());
    if (headerParts[0] !== 'type') {
        return [];
    }

    const groups: StoredResultGroup[] = RESULT_GROUPS.map(({ id, label, icon }) => ({ id, label, icon, items: [] }));
    for (let i = 1; i < lines.length; i++) {
        const parts = lines[i].split('\t');
        // Fewer than 3 columns (type, name, value) is a line cut off mid-write.
        if (parts.length < 3) {
            continue;
        }
        const g = RESULT_GROUPS.findIndex((def) => def.type === parts[0].trim());
        const name = parts[1].trim();
        if (g < 0 || !name) {
            continue;
        }
        const { prefix, isScalar } = RESULT_GROUPS[g];
        const value = parts.slice(2).join('\t').trim();
        groups[g].items.push({
            name,
            accessor: `${prefix}(${name})`,
            value,
            formattedValue: formatStoredResultValue(value, isScalar),
            isScalar,
        });
    }
    return groups.filter((group) => group.items.length > 0);
}

/**
 * Reads a TSV file that Stata may still be writing. No path or a missing file
 * reports `empty`; a read error (Windows can lock the file briefly) reports
 * `undefined` so the caller keeps what it shows; an unterminated last line is
 * parsed without that line. Either of the last two retries once after 75 ms.
 */
export class TsvFileLoader<T> {
    private retryTimer: ReturnType<typeof setTimeout> | null = null;

    constructor(
        private readonly parse: (content: string, options: TsvParseOptions) => T,
        private readonly empty: T,
        private readonly onLoad: (value: T | undefined) => void,
    ) {}

    load(filePath: string): void {
        this.cancelRetry();
        this.read(filePath, true);
    }

    dispose(): void {
        this.cancelRetry();
    }

    private read(filePath: string, allowRetry: boolean): void {
        if (!filePath || !fs.existsSync(filePath)) {
            this.onLoad(this.empty);
            return;
        }
        let raw: string;
        try {
            raw = fs.readFileSync(filePath, 'utf-8');
        } catch {
            if (allowRetry) { this.scheduleRetry(filePath); }
            this.onLoad(undefined);
            return;
        }
        const isUnterminated = raw.length > 0 && !raw.endsWith('\n') && !raw.endsWith('\r');
        this.onLoad(this.parse(raw, { dropUnterminatedLastLine: isUnterminated }));
        if (isUnterminated && allowRetry) { this.scheduleRetry(filePath); }
    }

    private scheduleRetry(filePath: string): void {
        this.cancelRetry();
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            this.read(filePath, false);
        }, 75);
    }

    private cancelRetry(): void {
        if (this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
        }
    }
}
