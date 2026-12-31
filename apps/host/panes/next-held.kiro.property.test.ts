import { Database } from "bun:sqlite";
import { afterEach, expect, it, setSystemTime } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { banner, lowest, talk } from "../../../packages/agents/codex/drawn.fixture.ts";
import { Chats } from "../../../packages/api/chats.ts";
import { core } from "../../../packages/api/core.ts";
import { herdr } from "../../../packages/api/herdr.ts";
import { Questions } from "../../../packages/api/questions.ts";
import { Receipts } from "../../../packages/api/receipts.ts";
import { pasted, type Runtime } from "../../../packages/api/runtime.ts";
import { Talk } from "../../../packages/api/talk.ts";
import { type Told, telling, whoFor } from "../../../packages/api/told.fixture.ts";
import { Turns } from "../../../packages/api/turns.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { kiroCodexProcess, parseTerminalProcesses, sharedTable } from "../agents/codex/kiro-terminal.ts";
import { processStartedAt } from "../platform/process-start.ts";
import * as held from "./next-held.ts";

const WRAPPER = "zsh (kiro-cli-term)", START = Date.UTC(2027, 0, 1), MINUTE = 60_000;
/** So often the processes are read at most, as on Windows, and so long herdr's list keeps that nobody it knows is in a pane. */
const TABLE_MS = 5_000, KEPT_MS = 2_000;
afterEach(() => { setSystemTime(); });

/** What somebody has started in the shell. `helps`: so many programs that Codex runs there for itself, each below the one before. The others are no Codex that has the terminal for itself, or none that this shell started. */
type Job = { is: "codex"; path: string; words: string[]; helps: number } | { is: "piped" | "fed" | "deeper" | "by npm" | "vim" | "claude" };
const PLAIN: Job = { is: "codex", path: "codex", words: [], helps: 0 };
const codex: fc.Arbitrary<Job> = fc.record({ is: fc.constant("codex" as const), path: fc.constantFrom("codex", "/opt/homebrew/bin/codex", "/Users/u/My Tools/codex"), words: fc.constantFrom<string[]>([], ["resume", "01a29f92-3b2c-75a0-955c-ad5789301a95"], ["--model", "gpt-6.3-astra"]), helps: fc.nat(2) });
const job: fc.Arbitrary<Job> = fc.oneof({ weight: 3, arbitrary: codex }, { weight: 2, arbitrary: fc.record({ is: fc.constantFrom("piped", "fed", "deeper", "by npm", "vim", "claude") }) });
/** A line of `ps -axo pid=,ppid=,pgid=,tpgid=,tty=,comm=`. */
const row = (pid: number, parent: number, group: number, front: number, tty: string, command: string): string => `${pid} ${parent} ${group} ${front} ${tty} ${command}`;
/** The processes of a job, whose own one has this number. `front`: the job that has the terminal. */
function rowsOf(job: Job, pid: number, shell: number, front: number, tty: string): string[] {
  const of = (n: number, parent: number, command: string, group = pid): string => row(pid + n, parent, group, front, tty, command);
  switch (job.is) {
    case "codex": return [of(0, shell, job.path), ...Array.from({ length: job.helps }, (_, n) => of(n + 1, pid + n, "/usr/bin/git"))];
    case "piped": return [of(0, shell, "codex"), of(1, shell, "tee")];
    case "fed": return [of(0, shell, "cat"), of(1, shell, "codex")];
    case "deeper": return [of(0, shell, "/bin/bash"), of(1, pid, "codex")];
    case "by npm": return [of(0, shell, "/opt/homebrew/bin/node"), of(1, pid, "codex")];
    case "vim": case "claude": return [of(0, shell, job.is)];
  }
}
/** A pane of a Mac with Kiro's shell integration: the shell is in a terminal of its own there. `front`: the number of the job that has that one, null for the shell at its prompt. */
interface Kiro { wrapper: number; shell: number; jobs: ReadonlyMap<number, Job>; front: number | null; ttys?: [outer: string, inner: string] }
const paneOf = ({ wrapper, shell, jobs, front, ttys: [outer, inner] = ["ttys0", "ttys1"] }: Kiro): string[] => [
  row(wrapper, 1, wrapper, wrapper, outer, WRAPPER), row(shell, wrapper, shell, front ?? shell, inner, "/bin/zsh"), ...[...jobs].flatMap(([pid, job]) => rowsOf(job, pid, shell, front ?? shell, inner)),
];

/** The runtime as the server builds it (herdr-core/next.ts), on such a Mac. `now`: its processes as they are; `born`: since when one runs, null for one that has ended; `fails`: `ps` does not answer. `reads`: when that was asked, and whether it did. */
function mac(kind: Runtime["kind"], socket: string, now: () => string[], born: (pid: number) => number | null, { words = () => null, fails = () => false }: { words?: (pid: number) => string[] | null; fails?: () => boolean } = {}) {
  const reads: { at: number; isGood: boolean }[] = [], rows = () => parseTerminalProcesses(now().join("\n"));
  const table = sharedTable(async () => { const at = Date.now(), isGood = !fails(); reads.push({ at, isGood }); return { at, rows: isGood ? rows() : [] }; });
  const stands = (pid: number) => { const one = rows().find((row) => row.pid === pid), startedAt = born(pid); return one && startedAt !== null ? { startedAt, group: one.group, front: one.foreground } : null; };
  const inner = held.kiroInner((info) => kiroCodexProcess(info, "darwin", table, stands, words));
  // nobody attaches to the stand-in of herdr-core
  return { runtime: held.proving(kind === "herdr" ? herdr(socket, undefined, false, null, null, held.omoIn, undefined, inner) : { ...core(socket, undefined, null, undefined, null, inner), screen: async () => "", history: async () => "" }), reads };
}
/** As the runtime tells of it: Kiro's program alone. */
const wrapped = (pid: number): Told => ({ told: null, commands: [[WRAPPER]], pids: [pid], shell: pid });
/** No process of this PC has these numbers. */
const pidOf = (pane: number, n: number): number => 2 ** 30 + pane * 1_000 + n, WRAPS = 0, SHELL = 1, [KIND] = [fc.constantFrom<Runtime["kind"]>("herdr", "herdr-core")];

it("tells of a Codex in front behind Kiro's terminal on a Mac what it would tell of one in the pane itself, and of nobody else there, whatever processes stand around it and in however many panes, by one look at them (#2420)", async () => {
  // `second`: another shell below the same program. Where no pane has that terminal nobody looks
  const pane = fc.record({ kiro: fc.nat(4).map((n) => n > 0), second: fc.nat(6).map((n) => n === 0), jobs: fc.array(job, { maxLength: 3 }), front: fc.option(fc.nat(2), { freq: 5 }) });
  // others of this Mac, each in a job of its own: below launchd, below the one before, or left by the first pane's shell; on any terminal
  const stranger = fc.record({ command: fc.constantFrom("codex", "/opt/homebrew/bin/codex", "/bin/zsh", WRAPPER, "node"), below: fc.constantFrom("launchd", "the one before", "a job"), tty: fc.constantFrom("??", "ttys0", "ttys1", "ttys3", "ttys99"), inFront: fc.boolean() });
  await fc.assert(fc.asyncProperty(KIND, fc.array(pane, { minLength: 1, maxLength: 10 }), fc.array(stranger, { maxLength: 6 }), async (kind, panes, strangers) => {
    setSystemTime(START);
    const at = (n: number, job: number): number => pidOf(n, 100 * (job + 1)), leads = panes.map(({ jobs, front }, n) => front !== null && jobs[front] ? { job: jobs[front], pid: at(n, front) } : null);
    const own = panes.map(({ kiro, second }, n) => { const lead = leads[n]!; return kiro && !second && lead?.job.is === "codex" ? { pid: lead.pid, argv: [lead.job.path, ...lead.job.words] } : null; });
    const rows = [
      ...panes.flatMap(({ kiro, second, jobs }, n) => !kiro ? [row(pidOf(n, WRAPS), 1, pidOf(n, WRAPS), pidOf(n, WRAPS), `ttys${2 * n}`, "/bin/zsh")]
        : [...paneOf({ wrapper: pidOf(n, WRAPS), shell: pidOf(n, SHELL), jobs: new Map(jobs.map((job, i) => [at(n, i), job])), front: leads[n]?.pid ?? null, ttys: [`ttys${2 * n}`, `ttys${2 * n + 1}`] }), ...second ? [row(pidOf(n, 9), pidOf(n, WRAPS), pidOf(n, 9), pidOf(n, 9), "ttys80", "/bin/zsh")] : []]),
      ...strangers.map(({ command, below, tty, inFront }, n) => { const pid = pidOf(50, n); return row(pid, below === "launchd" ? 1 : below === "a job" ? at(0, 0) : n > 0 ? pid - 1 : 1, pid, inFront ? pid : 1, tty, command); }),
    ];
    using there = telling(kind, panes.map(({ kiro }, n) => kiro ? wrapped(pidOf(n, WRAPS)) : { ...wrapped(pidOf(n, WRAPS)), commands: [["/bin/zsh"]] }));
    const { runtime, reads } = mac(kind, there.socket, () => rows, () => START - MINUTE, { words: (pid) => own.find((one) => one?.pid === pid)?.argv ?? null });
    expect(await whoFor(runtime, there.ids)).toEqual(own.map((one) => { const is = one && "codex"; return { list: is, chat: is, card: is }; }));
    expect(await Promise.all(there.ids.map(async (id) => (await runtime.running(id)).processes))).toEqual(panes.map(({ kiro }, n) => [own[n] ?? { pid: pidOf(n, WRAPS), argv: [kiro ? WRAPPER : "/bin/zsh"] }]));
    expect(reads.length).toBe(panes.some(({ kiro }) => kiro) ? 1 : 0);
  }), { numRuns: 40, examples: [["herdr", [{ kiro: true, second: false, jobs: [PLAIN], front: 0 }], []], ["herdr", [{ kiro: true, second: false, jobs: [PLAIN, PLAIN], front: 1 }], []]] });
}, 20_000);

/** What somebody does next in the shell, after so many ms: nobody can tell the order of what is in one. `again`: the new one gets the number of the one that ended last. `fails`: the processes cannot be read then. */
const step = fc.record({
  after: fc.oneof(fc.integer({ min: 1, max: TABLE_MS - 1 }), fc.integer({ min: TABLE_MS, max: 4 * TABLE_MS })), fails: fc.nat(4).map((n) => n === 0),
  does: fc.oneof({ weight: 3, arbitrary: fc.record({ starts: job, again: fc.boolean() }) }, fc.constant("ends" as const), fc.constant("stops" as const), fc.record({ goesOn: fc.nat(3) }), fc.constant("waits" as const)),
});
it("knows whoever is in front behind Kiro's terminal at each look, however they begin, stop, go on and end, and whoever has their number then: never one that is not, and a new one after five seconds at the latest, by a look at the processes no more often (#2420)", async () => {
  await fc.assert(fc.asyncProperty(KIND, fc.array(step, { minLength: 1, maxLength: 14 }), async (kind, steps) => {
    let now = START, front: number | null = null, since = now, free: number | null = null, number = 100, fails = false;
    const wrapper = pidOf(0, WRAPS), shell = pidOf(0, SHELL), jobs = new Map<number, Job>(), births = new Map([[wrapper, START - MINUTE], [shell, START - MINUTE]]);
    const ends = (): void => { if (front === null) return; jobs.delete(front); births.delete(front); free = front; front = null; };
    setSystemTime(now);
    using there = telling(kind, [wrapped(wrapper)]);
    const { runtime, reads } = mac(kind, there.socket, () => paneOf({ wrapper, shell, jobs, front }), (pid) => births.get(pid) ?? null, { fails: () => fails }), pane = there.ids[0]!;
    const isIn = (): boolean => front !== null && jobs.get(front)!.is === "codex";
    for (const { after, fails: isLost, does } of steps) {
      setSystemTime(now += after);
      fails = isLost;
      const last: number | null = front;
      if (does === "ends") ends();
      else if (does === "stops") front = null;
      else if (does !== "waits" && "goesOn" in does) front ??= [...jobs.keys()][does.goesOn] ?? null;
      else if (does !== "waits") {
        ends();
        const pid: number = does.again && free !== null ? free : pidOf(0, number += 100);
        jobs.set(pid, does.starts);
        births.set(pid, now);
        if (pid === free) free = null;
        front = pid;
      }
      if (front !== last || typeof does === "object" && "starts" in does) since = now;
      const [told] = (await runtime.running(pane)).processes, state = await runtime.state(pane), listed = (await runtime.read()).panes[0]!.agent?.id ?? null;
      const known = reads.findLast(({ isGood }) => isGood)?.at ?? -Infinity, what = `${JSON.stringify(does)} at ${now - START} ms, ${JSON.stringify([...jobs])}, in front ${front}`;
      expect(told!.pid, what).toBe(isIn() && births.get(front!)! <= known ? front! : wrapper);
      // after a look that failed the next one takes as long again
      const runs = isIn() && !reads.some(({ at, isGood }) => !isGood && at >= births.get(front!)!) ? now - births.get(front!)! : 0;
      if (runs >= TABLE_MS) expect(told!.pid, what).toBe(front!);
      // the list and the chat may hear of one so much later, and never of one that is not in front
      const isDue = runs >= TABLE_MS + KEPT_MS && now - since >= KEPT_MS;
      for (const agent of [state?.agent ?? null, listed]) if (agent !== null || isDue) expect([agent, isIn()], what).toEqual(["codex", true]);
    }
    // while no table was read at all each look tries it again
    const firsts = reads.findIndex(({ isGood }) => isGood);
    for (const [n, { at }] of reads.entries()) if (n > 0 && n > firsts && firsts >= 0) expect(at - reads[n - 1]!.at).toBeGreaterThanOrEqual(n === firsts ? 0 : TABLE_MS);
    fails = false;
    setSystemTime(now += TABLE_MS);
    const is = isIn() ? "codex" : null;
    expect((await whoFor(runtime, there.ids))[0]!.list).toBe(is);
  }), { numRuns: 150, examples: [
    // vim has its number half a second later; it is stopped, and goes on
    ["herdr", [{ after: 1, fails: false, does: { starts: PLAIN, again: false } }, { after: 500, fails: false, does: { starts: { is: "vim" }, again: true } }]],
    ["herdr", [{ after: 1, fails: false, does: { starts: PLAIN, again: false } }, { after: 500, fails: false, does: "stops" }, { after: 500, fails: false, does: { goesOn: 0 } }]],
  ] });
}, 20_000);

const TALKS = [["Which harbor closes first this winter?", "The northern harbor closes first, in the second week of December, and the southern one stays open."], ["Count the ships that came late today", "Three ships came late today, and each of them had told the harbor so before noon."], ["Who is the new pilot of the harbor?", "Nobody has that post yet, as the harbor looks for a pilot since the end of October."]] as const;
const idOf = (n: number): string => `01a2c2c2-0000-7000-8000-00000000000${n}`;
/** Those conversations in a home of Codex, each open in a process of its own, as Codex has it without its background server; and more processes, which have none open. */
const inTalks = (test: (cwd: string, pids: number[], others: number[]) => Promise<void>) => () => withTempDir("kiro-", async (folder) => {
  const root = realpathSync(folder), cwd = join(root, "work"), home = join(root, "codex"), day = join(home, "sessions/2026/12/30"), before = process.env["CODEX_HOME"];
  for (const path of [cwd, day]) mkdirSync(path, { recursive: true });
  const files = TALKS.map((said, n) => {
    const file = join(day, `rollout-2026-12-30T10-00-0${n}-${idOf(n)}.jsonl`), item = (role: string, type: string, text: string): object => ({ timestamp: "2026-12-30T10:00:01.000Z", type: "response_item", payload: { type: "message", role, content: [{ type, text }] } });
    writeFileSync(file, [{ timestamp: "2026-12-30T10:00:00.000Z", type: "session_meta", payload: { id: idOf(n), cwd, source: "cli" } }, item("user", "input_text", said[0]), item("assistant", "output_text", said[1])].map((line) => `${JSON.stringify(line)}\n`).join(""));
    return file;
  });
  { using list = new Database(join(home, "state_5.sqlite")); list.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, archived INTEGER, agent_role TEXT, created_at INTEGER, updated_at INTEGER, source TEXT)"); files.forEach((file, n) => list.query("INSERT INTO threads VALUES (?, ?, ?, 0, NULL, 1, ?, 'cli')").run(idOf(n), file, cwd, n)); }
  process.env["CODEX_HOME"] = home;
  const starts = (command: string) => Bun.spawn(["bash", "-c", command], { env: { PATH: process.env["PATH"] ?? "", HOME: root, CODEX_HOME: home }, stdin: "ignore", stdout: "pipe" });
  const all = [...files.map((file) => starts(`exec 7>>'${file}'; echo; exec -a codex sleep 60`)), ...Array.from({ length: 9 }, () => starts("echo; exec -a codex sleep 60"))];
  try {
    for (const { stdout } of all) await stdout.getReader().read();
    const pids = all.map(({ pid }) => pid);
    await test(cwd, pids.slice(0, files.length), pids.slice(files.length));
  } finally { for (const one of all) one.kill("SIGKILL"); if (before === undefined) delete process.env["CODEX_HOME"]; else process.env["CODEX_HOME"] = before; }
});
/** What such a Codex shows of a conversation, or of none, and with that what was typed: first in its line, and with Enter above that. Its own words in the line are grey, by which it is known to be empty. `left`: the shell has the terminal again, and writes below. */
const shows = (said: readonly [string, string] | null, [paste, enter]: readonly string[] = [], left = false): string => {
  const words = paste?.slice(6, -6), rows = [...banner, ...talk([...said ? [{ user: said[0] }, { answer: said[1] }, { over: true as const }] : [], ...enter && words ? [{ user: words }] : []], 100), ...lowest({ cols: 100, ruled: false, status: ["GPT-6 high", "/srv/shop"], draft: enter ? undefined : words }), ...left ? ["zsh: suspended  codex", "me@mac shop % "] : []];
  return rows.join("\n").replace(">_", "\x1b[1m>_\x1b[22m").replace("Ask Codex to do anything", "\x1b[2m$&\x1b[22m");
};

it.skipIf(process.platform !== "linux")("shows in the chat of a Codex behind Kiro's terminal the conversation that this one has open, whatever another one before it reported there (#2420)", inTalks(async (cwd, pids, [wrapper, shell]) => {
  await fc.assert(fc.asyncProperty(fc.nat(TALKS.length - 1), fc.option(fc.nat(TALKS.length - 1)), async (n, reported) => {
    using there = telling("herdr", [{ ...wrapped(wrapper!), screen: () => shows(TALKS[n]!), ...reported !== null && { session: { agent: "codex", source: "herdr:codex", kind: "id", value: idOf(reported) } } }], cwd);
    const { runtime } = mac("herdr", there.socket, () => paneOf({ wrapper: wrapper!, shell: shell!, jobs: new Map([[pids[n]!, PLAIN]]), front: pids[n]! }), processStartedAt), running = await runtime.running(there.ids[0]!);
    expect([running.session, running.report]).toEqual([null, undefined]);
    const { from, entries } = await new Chats(runtime).read(there.ids[0]!, { once: true });
    expect([from, entries.flatMap((entry) => "text" in entry ? [entry.text] : [])]).toEqual(["record", [...TALKS[n]!]]);
  }), { numRuns: 12, examples: [[0, null], [0, 1]] });
}), 30_000);

it.skipIf(process.platform !== "linux")("types a message to a Codex behind Kiro's terminal, also a first one, and nothing into the shell or to another program that has the terminal since a moment ago (#2420)", inTalks(async (cwd, pids, others) => {
  // stopped it is there still, and its line stands above the shell's
  const sent = fc.record({ then: fc.constantFrom("is there", "is there", "is stopped", "has ended", "gave way"), isNew: fc.boolean(), text: fc.stringMatching(/^[a-z]{3,9}( [a-z가-힣]{2,9}){1,4}$/) });
  await fc.assert(fc.asyncProperty(fc.array(sent, { minLength: TALKS.length, maxLength: TALKS.length }), async (sent) => {
    let isLater = false;
    const own = sent.map(({ isNew }, n) => ({ wrapper: others[3 * n]!, shell: others[3 * n + 1]!, pid: isNew ? others[3 * n + 2]! : pids[n]!, said: isNew ? null : TALKS[n]! })), isIn = (n: number): boolean => !isLater || sent[n]!.then === "is there";
    using there = telling("herdr", own.map(({ wrapper, said }, n) => ({ ...wrapped(wrapper), screen: (typed) => shows(said, typed, !isIn(n)) })), cwd);
    const rows = () => own.flatMap(({ wrapper, shell, pid }, n) => {
      const { then } = sent[n]!, jobs = new Map<number, Job>([...isLater && (then === "has ended" || then === "gave way") ? [] : [[pid, PLAIN] as const], ...isLater && then === "gave way" ? [[pidOf(n, 100), { is: "vim" }] as const] : []]);
      return paneOf({ wrapper, shell, jobs, front: isIn(n) ? pid : then === "gave way" ? pidOf(n, 100) : null, ttys: [`ttys${2 * n}`, `ttys${2 * n + 1}`] });
    });
    const { runtime } = mac("herdr", there.socket, rows, (pid) => pid >= pidOf(0, 0) ? Date.now() : processStartedAt(pid));
    const chats = new Chats(runtime), message = new Talk(runtime, new Questions(runtime, chats), chats, new Receipts(null), new Turns()), before = await Promise.all(there.ids.map((id) => chats.read(id)));
    expect(before.map(({ conversation }) => conversation === null)).toEqual(sent.map(({ isNew }) => isNew));
    isLater = true;
    const got = await Promise.all(sent.map(({ text }, n) => message.message(there.ids[n]!, { request: crypto.randomUUID(), text, files: [], conversation: before[n]!.conversation })));
    expect(got.map(({ result }, n) => [result, ...there.typed[n]!])).toEqual(sent.map(({ text }, n) => isIn(n) ? ["delivered", pasted(text), "enter"] : ["refused"]));
  }), { numRuns: 6, endOnFailure: true, examples: [[(["is there", "is stopped", "has ended"] as const).map((then) => ({ then, isNew: false, text: "go on" }))], [(["is there", "is stopped", "gave way"] as const).map((then) => ({ then, isNew: true, text: "go on" }))]] });
}), 30_000);
