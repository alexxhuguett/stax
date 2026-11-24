// Capacity gate on current memory pressure (runtime.md, "Capacity gate"; decision 2026-11-24).
// The swap level is only a warning: macOS grows swap beyond its first size and returns it
// slowly, so in the field run it stayed at 11-13 GB for days on an idle machine.

/** Parse `vm_stat` output: page size and the counters we use. */
export function parseVmStat(text) {
  const size = /page size of (\d+) bytes/.exec(text);
  const num = (label) => {
    const m = new RegExp(`^${label}:\\s+(\\d+)\\.?`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const out = {
    pageSize: size ? Number(size[1]) : 16384,
    freePages: num('Pages free'),
    inactivePages: num('Pages inactive'),
    speculativePages: num('Pages speculative'),
    compressorPages: num('Pages occupied by compressor'),
    swapouts: num('Swapouts'),
    swapins: num('Swapins'),
  };
  if (out.freePages === null) throw new Error('vm_stat output has no "Pages free" line');
  // macOS keeps free pages low on purpose; inactive and speculative pages are reclaimed without
  // swapping, so they count as available (free alone read ~3,900 pages on a busy 16 GB Mac).
  out.availablePages = out.freePages + (out.inactivePages ?? 0) + (out.speculativePages ?? 0);
  return out;
}

/** Parse `sysctl -n vm.swapusage` ("total = 2048.00M  used = 1259.62M  free = ..."). Used MB. */
export function parseSwapUsage(text) {
  const m = /used\s*=\s*([\d.]+)([MG])/.exec(text);
  if (!m) return null;
  return Number(m[1]) * (m[2] === 'G' ? 1024 : 1);
}

/** Parse `sysctl -n vm.loadavg` ("{ 1.85 2.31 2.40 }") into [load1, load5, load15]. */
export function parseLoadAvg(text) {
  const n = text.match(/[\d.]+/g);
  if (!n || n.length < 3) return null;
  return n.slice(0, 3).map(Number);
}

/**
 * Parse `df -Pk <path>` and return free GB, or null when unreadable. The POSIX format keeps one
 * line per file system; a wrapped line (a long device name without -P) is joined back.
 */
export function parseDfFreeGb(text) {
  const lines = String(text ?? '').trim().split('\n');
  if (lines.length < 2 || !/^Filesystem/i.test(lines[0])) return null;
  const cols = lines.slice(1).join(' ').trim().split(/\s+/);
  const avail = /^\d+$/.test(cols[3] ?? '') ? Number(cols[3]) : NaN;
  return Number.isFinite(avail) ? avail / 1024 / 1024 : null;
}

/** Parse Linux /proc/meminfo and /proc/vmstat (for a server): the same sample fields. */
export function parseLinux(meminfo, vmstat) {
  const kb = (k) => { const m = new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(meminfo); return m ? Number(m[1]) : null; };
  const v = (k) => { const m = new RegExp(`^${k}\\s+(\\d+)`, 'm').exec(vmstat); return m ? Number(m[1]) : null; };
  const avail = kb('MemAvailable');
  if (avail === null) throw new Error('/proc/meminfo has no MemAvailable line');
  return {
    pageSize: 4096,
    freePages: Math.floor((avail * 1024) / 4096),
    availablePages: Math.floor((avail * 1024) / 4096),
    compressorPages: 0,
    swapouts: v('pswpout'),
    swapins: v('pswpin'),
    swapUsedMb: ((kb('SwapTotal') ?? 0) - (kb('SwapFree') ?? 0)) / 1024,
  };
}

/**
 * Decide whether a new job may start.
 * @param {object|null} prev the previous sample ({t, freePages, compressorPages, swapouts, pageSize}) or null
 * @param {object} cur the current sample, plus {load5, diskFreeGb, swapUsedMb}
 * @param {object} limits runtime.capacity
 * @param {{demo?: boolean, reserved?: boolean}} holds a running demo or reserved lane
 * @returns {{ok: boolean, reasons: string[], warnings: string[]}}
 */
export function gate(prev, cur, limits, holds = {}) {
  const reasons = [];
  const warnings = [];
  const m = 1 - limits.margin_pct / 100; // stop this far below a "max" limit
  const up = 1 + limits.margin_pct / 100; // and this far above a "min" limit
  if (holds.demo) reasons.push('a demo is running');
  if (holds.reserved) reasons.push('a lane is reserved');
  const avail = cur.availablePages ?? cur.freePages;
  if (!Number.isFinite(avail)) reasons.push('available memory unknown');
  else if (avail < limits.min_free_pages * up) reasons.push(`available pages ${avail} under ${Math.round(limits.min_free_pages * up)}`);
  if (cur.load5 !== null && cur.load5 !== undefined && cur.load5 >= limits.max_load5 * m) reasons.push(`load5 ${cur.load5} over ${limits.max_load5 * m}`);
  // An unreadable disk value stops launches; the gate never turns itself off silently.
  if (!Number.isFinite(cur.diskFreeGb)) reasons.push('disk free unknown');
  else if (cur.diskFreeGb < limits.min_disk_gb * up) reasons.push(`disk free ${cur.diskFreeGb.toFixed(1)} GB under ${limits.min_disk_gb * up}`);
  if (prev && cur.t > prev.t) {
    const min = (cur.t - prev.t) / 60000;
    if (prev.swapouts !== null && cur.swapouts !== null) {
      const rate = (cur.swapouts - prev.swapouts) / min;
      if (rate >= limits.max_swapout_per_min * m) reasons.push(`swapping out ${Math.round(rate)} pages/min`);
    }
    if (prev.compressorPages !== null && cur.compressorPages !== null) {
      const mbPerMin = ((cur.compressorPages - prev.compressorPages) * cur.pageSize) / 1048576 / min;
      if (mbPerMin >= limits.max_compressor_growth_mb_per_min * m) reasons.push(`compressor growing ${Math.round(mbPerMin)} MB/min`);
    }
  }
  if (cur.swapUsedMb !== null && cur.swapUsedMb !== undefined && cur.swapUsedMb >= limits.swap_warn_mb) warnings.push(`swap used ${Math.round(cur.swapUsedMb)} MB (warning only)`);
  return { ok: reasons.length === 0, reasons, warnings };
}

/** Take a sample with injected command runners, so tests never touch the machine. */
export function sample({ run, readFile, platform, diskPath, now }) {
  let s;
  if (platform === 'darwin') {
    s = parseVmStat(run('vm_stat', []));
    s.swapUsedMb = parseSwapUsage(run('sysctl', ['-n', 'vm.swapusage']));
    const l = parseLoadAvg(run('sysctl', ['-n', 'vm.loadavg']));
    s.load5 = l ? l[1] : null;
  } else {
    s = parseLinux(readFile('/proc/meminfo'), readFile('/proc/vmstat'));
    const l = parseLoadAvg(readFile('/proc/loadavg'));
    s.load5 = l ? l[1] : null;
  }
  try {
    s.diskFreeGb = parseDfFreeGb(run('df', ['-Pk', diskPath]));
  } catch {
    s.diskFreeGb = null; // the gate reports "disk free unknown"
  }
  s.t = now.getTime();
  return s;
}
