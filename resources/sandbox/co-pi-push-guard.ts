// co-pi-push-guard.ts — a Pi extension baked into the sandbox image (#0043 TRD §4.8).
// It blocks `git push` and the GitHub CLI's PR and API commands in Pi's bash tool. Loaded with
// `-e /opt/co-sandbox/co-pi-push-guard.ts`. It has no imports: Pi loads it with no node_modules.
//
// Best effort, not a boundary: `bash -c`, `eval`, scripts and aliases bypass it. The real control
// is that the sandbox holds no forge credentials.

/** Wrappers that run the next command: dropped, with their own flags, before the program is read. */
const WRAPPERS = new Set([
  'command', 'env', 'exec', 'nohup', 'time', 'xargs', 'sudo', 'timeout', 'nice', 'stdbuf', 'then', 'do', 'else', 'if', 'while', '!',
])
/** Wrappers whose first non-flag word is not the program (`timeout 5 git push`). */
const WRAPPERS_WITH_ARGUMENT = new Set(['timeout'])
/** A wrapper's own options that take their value as the next word (`nice -n 10`, `stdbuf -o L`). A value joined to the flag (`-oL`, `-n10`) is one word already. */
const WRAPPER_OPTIONS_WITH_VALUE = new Set(['-n', '--adjustment', '-i', '-o', '-e', '--input', '--output', '--error', '-s', '-k', '--signal', '--kill-after'])
/** The same patterns as Claude's push guard, over the raw command: catches `sh -c "git push"` and eval strings. */
const RAW_BLOCKS: readonly { re: RegExp; name: string }[] = [
  { re: /\bgit\s+push\b/, name: 'git push' },
  { re: /\bgh\s+pr\s+(?:create|merge)\b/, name: 'gh pr' },
  { re: /\bgh\s+api\b/, name: 'gh api' },
]
/** Characters and words that end one simple command and start another. */
const SEPARATORS = /;|&&|\|\||\||&|\r?\n|\(|\)|\{|\}|`|\$\(/
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
/** git's global options that take their value as the next word. */
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env'])
const GH_OPTIONS_WITH_VALUE = new Set(['-R', '--repo', '--hostname'])

function unquote(word: string): string {
  return word.replace(/^['"]+|['"]+$/g, '')
}

/** The words of one simple command, with leading assignments and wrappers (and their flags) removed. */
function programWords(simple: string): string[] {
  const words = simple.split(/\s+/).map(unquote).filter((w) => w !== '')
  let i = 0
  while (i < words.length) {
    if (ASSIGNMENT.test(words[i])) {
      i++
    } else if (WRAPPERS.has(words[i])) {
      const takesArgument = WRAPPERS_WITH_ARGUMENT.has(words[i])
      i++
      while (i < words.length && words[i].startsWith('-')) i += WRAPPER_OPTIONS_WITH_VALUE.has(words[i]) ? 2 : 1
      if (takesArgument) i++ // the duration
    } else {
      break
    }
  }
  return words.slice(i)
}

function blockedGit(args: string[]): string | null {
  for (let i = 0; i < args.length; i++) {
    const word = args[i]
    if (word === '-c' || word.startsWith('-c')) {
      // `-c alias.p=push` makes `git p` a push. Any alias that mentions push is refused, used or not.
      const value = word === '-c' ? (args[i + 1] ?? '') : word.slice(2)
      if (/^alias\.[^=]+=.*\bpush\b/.test(value)) return 'git push'
    }
    if (GIT_OPTIONS_WITH_VALUE.has(word)) {
      i++ // its value
      continue
    }
    if (word.startsWith('-')) continue // --no-pager, -p, --git-dir=x, any other flag
    return word === 'push' ? 'git push' : null
  }
  return null
}

function blockedGh(args: string[]): string | null {
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (GH_OPTIONS_WITH_VALUE.has(args[i])) {
      i++
      continue
    }
    if (args[i].startsWith('-')) continue
    rest.push(args[i])
  }
  if (rest[0] === 'api') return 'gh api'
  if (rest[0] === 'pr' && (rest[1] === 'create' || rest[1] === 'merge')) return `gh pr ${rest[1]}`
  return null
}

/** The blocked command a bash command line contains (for example `git push`), or `null`. */
export function blockedCommand(command: string): string | null {
  for (const simple of command.split(SEPARATORS)) {
    const words = programWords(simple)
    if (words.length === 0) continue
    const program = words[0].split('/').pop() ?? ''
    const hit = program === 'git' ? blockedGit(words.slice(1)) : program === 'gh' ? blockedGh(words.slice(1)) : null
    if (hit !== null) return hit
  }
  for (const { re, name } of RAW_BLOCKS) if (re.test(command)) return name
  return null
}

export default function (pi: { on(e: 'tool_call', h: (ev: { toolName: string; input: { command?: unknown } }) => unknown): void }): void {
  pi.on('tool_call', (ev) => {
    if (ev.toolName !== 'bash' || typeof ev.input.command !== 'string') return undefined
    const hit = blockedCommand(ev.input.command)
    return hit
      ? {
          block: true,
          reason: `Corner Office sandbox: ${hit} is not allowed here. Push from your own terminal: the branch is in this workspace's sandbox worktree.`,
        }
      : undefined
  })
}
