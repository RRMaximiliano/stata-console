import { type ChildProcess } from 'child_process';
import { EventEmitter } from 'events';

/**
 * Backend contract between the console UI (StataTerminal) and whatever
 * actually runs Stata.
 *
 *  - `console`: spawns the Stata console binary (`stata-mp -q`) with piped
 *    stdin/stdout. macOS and Linux only.
 *  - `pystata`: spawns Python running `python/stata_bridge.py`, which drives
 *    Stata through PyStata (Stata 17+). Works on Windows, macOS, and Linux.
 *
 * This module has no `vscode` dependency so it can be unit-tested with node.
 */
export type BackendKind = 'console' | 'pystata';

export interface StataBackendEvents {
    /** Stata output. Line endings normalized to `\n`. Internal sentinels already removed. */
    output: [text: string];
    /** Diagnostic text from the backend process itself (not Stata results). */
    stderr: [text: string];
    /** The batch with this id has finished (even if a command in it errored). */
    done: [batchId: number];
    /** The backend is initialized and accepting batches (PyStata init can take seconds). */
    ready: [];
    /** The underlying process exited. */
    exit: [code: number | null];
    error: [err: Error];
}

export interface StataBackend {
    readonly kind: BackendKind;
    /** Human-readable description, e.g. "Stata console — /usr/local/bin/stata-mp". */
    readonly label: string;

    /** Spawn the process. `cwd` becomes Stata's initial working directory. */
    start(cwd: string): void;

    /**
     * Queue a batch of single-line Stata commands, executed in order.
     * Returns a batch id; `done` fires with that id once the whole batch has run.
     * Batches submitted before `ready` are queued and run afterwards.
     * Throws if the backend is alive but refuses the batch, so no `done` will
     * ever arrive for it.
     */
    execute(commands: string[]): number;

    /** Request a Stata `--Break--` of the currently running command. */
    interrupt(): void;
    isRunning(): boolean;
    /**
     * Shut down: detach every listener, ask Stata to `exit, clear` so it can
     * clean up its temp files and close open logs, and kill the process if it
     * is still running two seconds later.
     */
    dispose(): void;

    on<E extends keyof StataBackendEvents>(event: E, listener: (...args: StataBackendEvents[E]) => void): this;
    off<E extends keyof StataBackendEvents>(event: E, listener: (...args: StataBackendEvents[E]) => void): this;
}

/** Typed EventEmitter base for backend implementations. */
export abstract class BaseBackend extends EventEmitter implements StataBackend {
    abstract readonly kind: BackendKind;
    abstract readonly label: string;
    abstract start(cwd: string): void;
    abstract execute(commands: string[]): number;
    abstract interrupt(): void;
    abstract isRunning(): boolean;
    abstract dispose(): void;

    /** Set by dispose: no event reaches a listener after it. */
    protected disposed = false;

    override on<E extends keyof StataBackendEvents>(event: E, listener: (...args: StataBackendEvents[E]) => void): this {
        return super.on(event, listener as (...args: unknown[]) => void);
    }

    override off<E extends keyof StataBackendEvents>(event: E, listener: (...args: StataBackendEvents[E]) => void): this {
        return super.off(event, listener as (...args: unknown[]) => void);
    }

    protected fire<E extends keyof StataBackendEvents>(event: E, ...args: StataBackendEvents[E]): void {
        // An 'error' emitted with no listener would throw in the extension host.
        if (!this.disposed) {
            this.emit(event, ...args);
        }
    }
}

/** Kill `proc` if the extension host exits first, so closing VS Code leaves no Stata running. */
export function killOnHostExit(proc: ChildProcess): void {
    const kill = () => { proc.kill('SIGKILL'); };
    process.once('exit', kill);
    proc.once('exit', () => process.removeListener('exit', kill));
}

/**
 * Convert a filesystem path to a form that is safe inside a double-quoted
 * Stata string on every platform. Stata on Windows accepts forward slashes,
 * and backslashes are dangerous there because `\` escapes a following
 * backtick or `$` (e.g. `C:\Users\$name`).
 */
export function toStataPath(fsPath: string): string {
    return fsPath.replace(/\\/g, '/');
}
