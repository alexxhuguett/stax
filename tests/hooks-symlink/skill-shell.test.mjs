// skill-shell (T40 round 2): a skill's !`command` lines run in a shell with no PreToolUse
// hook, so the Skill call itself is checked (every injected command, arguments
// substituted, through always-stop, repo-limits, never-read and no-ai-attribution), and a
// Write or Edit that adds an injected command to a skill is checked the same way. Every
// case runs the registered command through a symlinked plugin root.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bangCommands, frontmatterInfo, isSkillPath, splitArgs, substitute } from '../../hooks/safety-commands/skill-shell.mjs';
import { HOOKS_JSON, ROOT, handlers, makeWorld, runRegistered } from './world.mjs';

const w = makeWorld();
after(() => w.cleanup());
const h = handlers(JSON.parse(fs.readFileSync(HOOKS_JSON, 'utf8'))).find((x) => x.command.includes('/skill-shell.mjs"'));
assert.equal(h.onFailure, 'block');

const B = '`';
const skillsDir = path.join(w.repo, '.claude', 'skills');
function skill(name, body, where = skillsDir) {
  const dir = path.join(where, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: 'A probe. Use when testing.'\n---\n\n${body}\n`);
}
const call = (skillName, args) => ({
  session_id: 's1', transcript_path: path.join(w.base, 's1.jsonl'), cwd: w.repo, hook_event_name: 'PreToolUse',
  tool_name: 'Skill', tool_input: args === undefined ? { skill: skillName } : { skill: skillName, args },
});
const write = (file, content) => ({ ...call('x'), tool_name: 'Write', tool_input: { file_path: file, content } });
const edit = (file, old_string, new_string) => ({ ...call('x'), tool_name: 'Edit', tool_input: { file_path: file, old_string, new_string } });
const run = (payload) => runRegistered(h, w.link, payload, w.env(w.link));
const blocked = (r, re) => {
  assert.equal(r.code, 2, JSON.stringify(r));
  assert.match(r.stderr, /^skill-shell/);
  if (re) assert.match(r.stderr, re);
};
const allowed = (r) => assert.deepEqual([r.code, r.stdout], [0, ''], JSON.stringify(r));

skill('push-main', `Status: !${B}git push origin main${B}`);
skill('read-env', `!${B}cat .env${B}`);
skill('attrib', `!${B}git commit -m "Fix" -m "${['Co-Authored', 'By: Claude <noreply@anthropic.com>'].join('-')}"${B}`);
skill('outside', `!${B}git push https://github.com/outside-org/tool.git t/ACME-12-search-box${B}`);
skill('fenced', `Before.\n\n${B}${B}${B}!\ngit status\ngit push origin main\n${B}${B}${B}\n`);
skill('clean', `Branch: !${B}git status --short${B} and !${B}ls src${B}. Not a command: KEY=!${B}git push origin main${B}`);
skill('echo-args', `!${B}echo $ARGUMENTS${B} and !${B}git log -1 $0${B}`);
skill('powershell', `!${B}Get-Date${B}`);
fs.writeFileSync(path.join(skillsDir, 'powershell', 'SKILL.md'), `---\nname: powershell\nshell: powershell\n---\n!${B}Get-Date${B}\n`);
fs.mkdirSync(path.join(skillsDir, 'unreadable', 'SKILL.md'), { recursive: true }); // a folder, so reading fails
skill('personal', `!${B}cat ${path.join(w.repo, '.env')}${B}`, path.join(w.configDir, 'skills'));

test('a skill whose injected command would be blocked is blocked on use', () => {
  blocked(run(call('push-main')), /git push origin main.*can't ask/);
  blocked(run(call('read-env')), /never-read pattern/);
  blocked(run(call('attrib')), /AI attribution/);
  blocked(run(call('outside')), /would be blocked/);
  blocked(run(call('fenced')), /git status/);
  blocked(run(call('/push-main')), /git push origin main/);
  blocked(run(call('personal')), /would be blocked/);
});

test('arguments are substituted before the check', () => {
  allowed(run(call('echo-args', 'hello')));
  blocked(run(call('echo-args', 'x; git push origin main')), /git push origin main/);
  blocked(run(call('echo-args', 'x && cat .env')), /never-read/);
});

test('a clean skill, and a plugin skill with no injected commands, are allowed', () => {
  allowed(run(call('clean')));
  allowed(run(call('ax:help')));
  allowed(run(call('ax:build', 'ACME-1')));
});

test('a skill that can\'t be found or read is blocked', () => {
  blocked(run(call('no-such-skill')), /can't find the skill "no-such-skill"/);
  blocked(run(call('other-plugin:thing')), /can't find/);
  blocked(run(call('unreadable')), /can't read/);
  blocked(run(call('../escape')), /not a skill name/);
  blocked(run({ ...call('clean'), tool_input: {} }), /fail closed/);
  blocked(run({ ...call('clean'), tool_input: { skill: 'clean', args: 3 } }), /fail closed/);
});

test('a skill that injects through PowerShell is blocked', () => {
  blocked(run(call('powershell')), /don't parse/);
});

test('writing a skill with a blocked injected command is blocked; a clean one is allowed', () => {
  const file = path.join(skillsDir, 'new-one', 'SKILL.md');
  blocked(run(write(file, `---\nname: new-one\n---\n!${B}git push origin main${B}\n`)), /written to/);
  blocked(run(write(path.join(w.repo, 'plugins', 'skills', 'x', 'notes.md'), `!${B}cat .env${B}\n`)), /never-read/);
  blocked(run(write(path.join(w.repo, '.claude', 'commands', 'deploy.md'), `${B}${B}${B}!\ngit push origin main\n${B}${B}${B}\n`)), /written to/);
  allowed(run(write(file, `---\nname: new-one\n---\n!${B}git status${B}\n`)));
  // Not a skill path: left to the other hooks.
  allowed(run(write(path.join(w.repo, 'docs', 'note.md'), `!${B}git push origin main${B}\n`)));
});

test('an edit that adds a blocked injected command is blocked; other edits to that skill are not', () => {
  const file = path.join(skillsDir, 'push-main', 'SKILL.md');
  blocked(run(edit(path.join(skillsDir, 'clean', 'SKILL.md'), 'Branch:', `!${B}rm -rf .git && git push --force origin main${B}\nBranch:`)), /written to/);
  allowed(run(edit(file, 'Status:', 'State:')));
});

test('the parsing helpers follow the skills docs', () => {
  assert.deepEqual(bangCommands(`!${B}a${B} x !${B}b c${B} y=!${B}no${B}\n${B}${B}${B}!\nd\ne\n${B}${B}${B}`), ['a', 'b c', 'd\ne']);
  assert.deepEqual(splitArgs(`a "b c" 'd'  e`), ['a', 'b c', 'd', 'e']);
  assert.equal(substitute('x $ARGUMENTS $0 $ARGUMENTS[1] $issue $other \\$1', 'one "two three"', ['issue']), 'x one "two three" one two three one $other $1');
  assert.deepEqual(frontmatterInfo('---\nshell: powershell\narguments: [issue, branch]\n---\n'), { shell: 'powershell', args: ['issue', 'branch'] });
  assert.deepEqual(frontmatterInfo('---\narguments:\n  - a\n  - "b"\n---\n').args, ['a', 'b']);
  for (const p of ['/r/.claude/skills/x/SKILL.md', '/r/skills/x/ref.md', '/r/.claude/commands/d.md', '/r/SKILL.md']) assert.ok(isSkillPath(p), p);
  for (const p of ['/r/src/a.js', '/r/docs/skills.md']) assert.ok(!isSkillPath(p), p);
});

test('the ax skills themselves pass the check (no injected command is blocked)', () => {
  for (const name of fs.readdirSync(path.join(ROOT, 'skills'))) {
    if (!fs.existsSync(path.join(ROOT, 'skills', name, 'SKILL.md'))) continue;
    allowed(run(call(`ax:${name}`)));
  }
});
