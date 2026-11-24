// A fake machine for runtime CLI tests: commands answered in memory, launches recorded, no real
// process started. Shared by the regression tests (not a test file itself).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { main } from '../../scripts/runtime.mjs';

export const VM = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 90000.\nPages inactive: 1000.\nPages speculative: 100.\nPages occupied by compressor: 1000.\nSwapins: 1.\nSwapouts: 1.\n';
export const BRIEF = 'Build ACME-7 on branch t/acme-7-x. Read the ticket, write tests first, build, push, open a PR. Report at the end.';

export function fakeMachine({ prs = [], devRun = [{ status: 'completed', conclusion: 'success' }], gitResults = {}, accounts = true, timezone = null, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stax-reg-'));
  // Never read the real config dir: domain.yml, projects/ and machine.yml live in a temp one.
  const configDir = path.join(dir, 'cfg');
  fs.mkdirSync(configDir);
  const rt = path.join(dir, 'rt');
  const config = path.join(dir, 'config.yml');
  fs.writeFileSync(config, 'version: 1\n' + (timezone ? `timezone: ${timezone}\n` : '') + 'identity:\n  github: builder\nruntime:\n  launch_gap_s: 0\n'
    + (accounts ? `  accounts:\n    - name: main\n      config_dir: ${dir}/acct-main\n    - name: spare\n      config_dir: ${dir}/acct-spare\n` : ''));
  const alive = new Set();
  const spawned = [];
  const calls = [];
  const killed = [];
  const slept = [];
  const state = { commands: new Map(), stubborn: new Set(), prs, df: 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/x 1 1 104857600 10% /\n' };
  let nextPid = 1000;
  const deps = {
    cwd: dir,
    env: { CLAUDE_CONFIG_DIR: configDir, ...env },
    platform: 'darwin',
    exists: (p) => fs.existsSync(p),
    exec: (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'vm_stat') return { status: 0, stdout: VM, stderr: '' };
      if (cmd === 'sysctl' && args[1] === 'vm.swapusage') return { status: 0, stdout: 'total = 2048.00M  used = 100.00M  free = 1948.00M', stderr: '' };
      if (cmd === 'sysctl') return { status: 0, stdout: '{ 1.0 2.0 3.0 }', stderr: '' };
      if (cmd === 'df') return { status: 0, stdout: state.df, stderr: '' };
      if (cmd === 'ps' && state.commands.has(Number(args[1]))) return { status: 0, stdout: state.commands.get(Number(args[1])), stderr: '' };
      if (cmd === 'ps') return alive.has(Number(args[1])) ? { status: 0, stdout: 'claude -p --output-format json', stderr: '' } : { status: 1, stdout: '', stderr: '' };
      if (cmd === 'kill') return { status: alive.has(Number(args[1])) ? 0 : 1, stdout: '', stderr: '' };
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return { status: 0, stdout: JSON.stringify(state.prs), stderr: '' };
      if (cmd === 'gh' && args[0] === 'run') return { status: 0, stdout: JSON.stringify(state.devRun ?? devRun), stderr: '' };
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') return { status: 0, stdout: '', stderr: '' };
      if (cmd === 'git') {
        const key = args.join(' ');
        for (const [k, v] of Object.entries(gitResults)) if (key.startsWith(k)) return v;
        if (args[0] === 'rev-parse') return { status: 1, stdout: '', stderr: 'not a repo' };
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: `unexpected ${cmd}` };
    },
    killGroup: (pid, signal) => {
      killed.push(pid);
      if (!state.stubborn.has(pid) || signal === 'SIGKILL') alive.delete(pid);
    },
    sleep: (ms) => { slept.push(ms); },
    spawnDetached: (cmd, args, o) => {
      const pid = nextPid++;
      alive.add(pid);
      spawned.push({ cmd, args, o, pid });
      return pid;
    },
  };
  const cli = (...argv) => main([...argv, '--config', config, '--runtime-dir', rt], deps);
  /** End the running job `id` with this report. */
  const finish = (id, report) => {
    const s = spawned.filter((x) => x.args.includes(id)).at(-1);
    alive.delete(s.pid);
    fs.writeFileSync(s.o.stdout, JSON.stringify(report));
  };
  const killedSignals = [];
  const kg = deps.killGroup;
  deps.killGroup = (pid, signal) => { killedSignals.push([pid, signal]); kg(pid, signal); };
  return { dir, rt, deps, cli, alive, spawned, calls, config, state, finish, configDir, gitResults, killed, killedSignals, slept };
}
