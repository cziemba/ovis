/** Read-only Codex discovery behind Kiro's macOS shell-integration PTY. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ProcessInfo } from "../../herdr/client.ts";
import { darwinArgv, darwinJob } from "../../platform/darwin-process.ts";

export interface TerminalProcess {
  pid: number; parent: number; group: number; foreground: number; tty: string; command: string;
}

function wrapperPid(info: ProcessInfo | undefined): number | null {
  const processes = info?.foreground_processes ?? [];
  const wrapper = processes.length === 1 ? processes[0] : undefined;
  return wrapper?.pid === info?.shell_pid && wrapper?.argv?.length === 1
    && wrapper.argv[0] === "zsh (kiro-cli-term)" ? wrapper.pid : null;
}

/**
 * Whether herdr reports Kiro's shell-integration wrapper as the pane's one foreground process, on macOS:
 * a fact of herdr's own, so the pane stays a nested terminal while a process-table probe fails or races.
 */
export function kiroWrapper(info: ProcessInfo | undefined, platform = process.platform): boolean {
  // the nested Codex behind it is proven on macOS alone: elsewhere the pane stays a plain one
  return platform === "darwin" && wrapperPid(info) !== null;
}

export function kiroNested(info: ProcessInfo | undefined, labelled: boolean, platform = process.platform): boolean {
  return platform === "darwin" && (wrapperPid(info) !== null || (info === undefined && !labelled));
}

export function parseTerminalProcesses(text: string): TerminalProcess[] {
  return text.split("\n").flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.+)$/);
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]),
      foreground: Number(match[4]), tty: match[5]!, command: match[6]!.trim() }] : [];
  });
}

/**
 * Each Codex that the wrapper's one direct shell has started in its terminal, never arbitrary descendants. Which of them is in
 * front, if any, changes faster than the processes are read. One shares its job with nobody but what it runs itself, as git.
 */
export function nestedCodexes(wrapper: number, rows: readonly TerminalProcess[]): { shell: number; codex: TerminalProcess }[] {
  const outer = rows.find((row) => row.pid === wrapper), [shell, ...others] = rows.filter((row) => row.parent === wrapper);
  if (outer?.command !== "zsh (kiro-cli-term)" || !shell || others.length > 0) return [];
  if (!/^\/(?:bin|usr\/bin)\/(?:zsh|bash|sh)$/.test(shell.command) || !/^ttys\d+$/.test(shell.tty) || shell.tty === outer.tty) return [];
  const here = rows.filter((row) => row.tty === shell.tty);
  return here.filter((row) => row.parent === shell.pid && /(?:^|\/)codex$/.test(row.command)).flatMap((codex) => {
    const own = new Set([codex.pid]), job = here.filter((row) => row.group === codex.group);
    for (let before = 0; before < own.size;) { before = own.size; for (const row of job) if (own.has(row.parent)) own.add(row.pid); }
    return job.every((row) => own.has(row.pid)) ? [{ shell: shell.pid, codex }] : [];
  });
}

/** All processes of this Mac, and when they began to be read. */
export interface ProcessTable { at: number; rows: readonly TerminalProcess[] }
const exec = promisify(execFile);
async function processTable(): Promise<ProcessTable> {
  const at = Date.now();
  const { stdout } = await exec("/bin/ps", ["-axo", "pid=,ppid=,pgid=,tpgid=,tty=,comm="],
    { timeout: 2000, maxBuffer: 2 * 1024 * 1024 });
  return { at, rows: parseTerminalProcesses(stdout) };
}

/** As often as those of Windows are read (common/agent-processes.ts). */
const PROCESS_TABLE_MS = 5000;
/** One table for all who ask. While none can be read the last one stands: it is right of whoever runs since then, and lacks only who came later. */
export function sharedTable(read = processTable): () => Promise<ProcessTable> {
  let last: { at: number; table: Promise<ProcessTable> } | undefined, good: ProcessTable | undefined;
  return () => {
    const now = Date.now();
    if (last && now >= last.at && now - last.at < PROCESS_TABLE_MS) return last.table;
    const mine = { at: now, table: read().then((table) => {
      if (table.rows.length === 0) throw new Error("ps named no process");
      return good = table;
    }).catch((error: unknown) => {
      if (good) return good;
      if (last === mine) last = undefined;
      throw error;
    }) };
    last = mine;
    return mine.table;
  };
}
const recentTable = sharedTable();

/**
 * The Codex that is in front behind Kiro's wrapper now, null where none is. The table is only there to find it: whether it still
 * runs, and has its terminal, the kernel says at each look, without a child process. A number that began to run after the table
 * was read is another process by now. The verified births let no later request reuse a replaced process's binding.
 */
export async function kiroCodexProcess(info: ProcessInfo | undefined, platform = process.platform,
  read = recentTable, job = darwinJob, words = darwinArgv): Promise<{ pid: number; argv: string[]; identity: string } | null> {
  const wrapper = wrapperPid(info);
  if (platform !== "darwin" || wrapper === null) return null;
  try {
    const { at, rows } = await read();
    for (const { shell, codex } of nestedCodexes(wrapper, rows)) {
      const now = [wrapper, shell, codex.pid].flatMap((pid) => { const one = job(pid); return one && one.startedAt <= at ? [{ pid, ...one }] : []; }), [outer, , own] = now;
      if (!outer || !own || outer.group !== outer.front || own.group !== own.front) continue;
      const argv = words(codex.pid);
      return { pid: codex.pid, argv: argv?.[0] === codex.command ? argv : [codex.command], identity: now.map(({ pid, startedAt }) => `${pid}:${startedAt}`).join() };
    }
  } catch { /* nothing can be read */ }
  return null;
}
