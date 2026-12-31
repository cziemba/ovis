import { expect, it } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { ProcessInfo } from "../../herdr/client.ts";
import { darwinArgv, darwinJob } from "../../platform/darwin-process.ts";
import { kiroCodexProcess, kiroNested, kiroWrapper, nestedCodexes, parseTerminalProcesses, sharedTable, type TerminalProcess } from "./kiro-terminal.ts";

const info = { shell_pid: 10, foreground_processes: [{ pid: 10, argv: ["zsh (kiro-cli-term)"] }] } as ProcessInfo;
const table = () => parseTerminalProcesses(`
 10 1 10 10 ttys001 zsh (kiro-cli-term)
 20 10 20 30 ttys002 /bin/zsh
 30 20 30 30 ttys002 codex
 40 1 40 40 ttys003 codex
`);
/** The processes of `rows`, read at 5, and where each of `now` stands since then, which began at `born`. */
const find = (rows = table(), now = rows, born = (_pid: number) => 1, words = (_pid: number): string[] | null => null) => kiroCodexProcess(info, "darwin", async () => ({ at: 5, rows }),
  (pid) => { const row = now.find((row) => row.pid === pid); return row ? { startedAt: born(pid), group: row.group, front: row.foreground } : null; }, words);

it("selects only the known wrapper's nested foreground Codex", async () => {
  expect(nestedCodexes(10, table()).map(({ codex }) => codex.pid)).toEqual([30]);
  expect(await find()).toEqual({ pid: 30, argv: ["codex"], identity: "10:1,20:1,30:1" });
  expect((await find(table(), table(), () => 1, () => ["codex", "resume", "one"]))?.argv).toEqual(["codex", "resume", "one"]);
  // the words of another program are none of its own
  expect((await find(table(), table(), () => 1, () => ["vim", "codex"]))?.argv).toEqual(["codex"]);
});

it("changes the binding identity when any nested process is replaced between requests", async () => {
  const discover = (replaced?: number) => find(table(), table(), (pid) => pid === replaced ? 2 : 1);
  const first = await discover();
  expect(first).not.toBeNull();
  expect(await discover()).toEqual(first);
  for (const pid of [10, 20, 30]) {
    const replacement = await discover(pid);
    expect(replacement).not.toBeNull();
    expect(replacement!.pid).toBe(first!.pid);
    expect(replacement!.identity).not.toBe(first!.identity);
  }
});

it("does not search normal shells or other platforms", async () => {
  let reads = 0;
  const read = async () => { reads++; return { at: 5, rows: table() }; };
  expect(await kiroCodexProcess(info, "linux", read)).toBeNull();
  expect(await kiroCodexProcess({ ...info, foreground_processes: [{ pid: 10, argv: ["/bin/zsh"] }] } as ProcessInfo,
    "darwin", read)).toBeNull();
  expect(reads).toBe(0);
});

it("rejects background agents, shared foreground groups, multiple shells, and deeper descendants", async () => {
  const rejected: TerminalProcess[][] = [], reject = (change: (rows: TerminalProcess[]) => void) => { const rows = table(); change(rows); rejected.push(rows); };
  reject((rows) => { rows[2]!.foreground = 20; });
  reject((rows) => { rows[2]!.parent = 999; });
  reject((rows) => { rows[2]!.tty = "ttys001"; });
  reject((rows) => { rows[2]!.command = "echo codex"; });
  reject((rows) => { rows.push({ ...rows[1]!, pid: 21 }); });
  reject((rows) => { rows.push({ ...rows[2]!, pid: 31, command: "other" }); });
  reject((rows) => { rows[0]!.foreground = 99; });
  for (const rows of rejected) expect([rows, await find(rows)]).toEqual([rows, null]);
});

it("keeps a Codex that runs a program for itself in front, and none beside one that is not its own", async () => {
  const [, , codex] = table(), own = [...table(), { ...codex!, pid: 31, parent: 30, command: "git" }, { ...codex!, pid: 32, parent: 31, command: "less" }];
  expect((await find(own))?.pid).toBe(30);
  expect(await find([...own, { ...codex!, pid: 33, parent: 20, command: "tee" }])).toBeNull();
});

it("goes by where each process stands now, though the table is of a moment ago", async () => {
  const now = (change: (rows: TerminalProcess[]) => TerminalProcess[]) => find(table(), change(table()));
  // stopped, or behind another one: the shell or that has the terminal, and it goes on
  for (const front of [20, 50]) expect(await now((rows) => rows.map((row) => row.tty === "ttys002" ? { ...row, foreground: front } : row))).toBeNull();
  expect((await find(table().map((row) => row.tty === "ttys002" ? { ...row, foreground: 20 } : row), table()))?.pid).toBe(30);
  // one that has ended, and one that has its number since
  for (const gone of [10, 20, 30]) {
    expect(await now((rows) => rows.filter(({ pid }) => pid !== gone))).toBeNull();
    expect(await find(table(), table(), (pid) => pid === gone ? 6 : 1)).toBeNull();
  }
  expect(await kiroCodexProcess(info, "darwin", async () => { throw new Error("timeout"); }, () => null)).toBeNull();
  expect(parseTerminalProcesses("malformed\n")).toEqual([]);
});

it.skipIf(process.platform !== "darwin")("finds on this Mac the Codex that is in front in such a terminal, by one table, and nobody while it is stopped or once it has ended", () => withTempDir("kiro-", async (folder) => {
  symlinkSync("/bin/sleep", join(folder, "codex"));
  // `script` gives the shell a terminal of its own, as Kiro's program does
  const outer = Bun.spawn(["/bin/bash", "-c", 'exec -a "zsh (kiro-cli-term)" /usr/bin/script -q /dev/null /bin/zsh -f'], { env: { PATH: `${folder}:/usr/bin:/bin`, HOME: folder, TERM: "xterm" }, terminal: { cols: 80, rows: 24 } });
  const pane = { shell_pid: outer.pid, foreground_processes: [{ pid: outer.pid, argv: ["zsh (kiro-cli-term)"] }] } as ProcessInfo;
  const until = async (isThere: boolean, read?: ReturnType<typeof sharedTable>) => {
    for (const deadline = Date.now() + 12_000; ;) {
      const found = await kiroCodexProcess(pane, "darwin", read ?? sharedTable());
      if ((found !== null) === isThere || Date.now() > deadline) return found;
      await Bun.sleep(50);
    }
  };
  /** What `ps` and the kernel say of it and of all below it, for whoever reads of a failure: nobody can look at CI's Mac. */
  const standing = async (): Promise<string> => {
    const { rows } = await sharedTable()(), own = new Set([outer.pid]);
    for (const { pid, parent } of rows) if (own.has(parent)) own.add(pid);
    return rows.filter(({ pid }) => own.has(pid)).map((row) => JSON.stringify({ ...row, kernel: darwinJob(row.pid), words: darwinArgv(row.pid) })).join("\n");
  };
  try {
    outer.terminal!.write("codex 60\r");
    expect(await until(true), await standing()).toMatchObject({ argv: ["codex", "60"] });
    const table = sharedTable();
    expect(await until(true, table), await standing()).not.toBeNull();
    for (const [keys, isThere] of [["\x1a", false], ["fg\r", true], ["\x03", false]] as const) {
      outer.terminal!.write(keys);
      expect([keys, await until(isThere, table) !== null], await standing()).toEqual([keys, isThere]);
    }
  } finally { outer.kill("SIGKILL"); await outer.exited; }
}), 60_000);

it("reads herdr's wrapper fact on macOS only, and only for the wrapper herdr started", () => {
  expect(kiroWrapper(info, "darwin")).toBe(true);
  expect(kiroWrapper(info, "linux")).toBe(false);
  expect(kiroWrapper({ ...info, shell_pid: 11 } as ProcessInfo, "darwin")).toBe(false);
  expect(kiroWrapper({ ...info, foreground_processes: [{ pid: 10, argv: ["/bin/zsh"] }] } as ProcessInfo, "darwin")).toBe(false);
  expect(kiroWrapper(undefined, "darwin")).toBe(false);
});

it("tells a nested pane on macOS by the wrapper, or by missing process facts for a pane herdr does not label Codex", () => {
  expect(kiroNested(info, true, "darwin")).toBe(true);
  expect(kiroNested(undefined, false, "darwin")).toBe(true);
  expect(kiroNested(undefined, true, "darwin")).toBe(false);
  expect(kiroNested(undefined, false, "linux")).toBe(false);
  expect(kiroNested(info, false, "linux")).toBe(false);
  expect(kiroNested({ shell_pid: 10, foreground_processes: [{ pid: 10, argv: ["/bin/zsh"] }] } as ProcessInfo, false, "darwin")).toBe(false);
});
