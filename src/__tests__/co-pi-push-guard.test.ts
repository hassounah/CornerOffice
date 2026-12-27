import { describe, it, expect, vi } from 'vitest'
import register, { blockedCommand } from '../../resources/sandbox/co-pi-push-guard'

// ---------------------------------------------------------------------------
// The Pi push guard (#0043 TRD §4.8, §10.2): best effort, word-boundary matching.
// ---------------------------------------------------------------------------

describe('blockedCommand', () => {
  it.each([
    'git push',
    'git push origin main',
    'cd x && git push',
    'cd x; git push',
    'false || git push',
    'echo hi | git push',
    'sleep 1 & git push',
    'echo a\ngit push',
    'git -C x push',
    'git --no-pager push',
    'git -c a=b push',
    'git -p push',
    'git --git-dir=/x/.git --work-tree /x push',
    '/usr/bin/git push',
    'FOO=1 git push',
    'FOO=1 BAR=2 /usr/bin/git push',
    '(git push)',
    '$(git push)',
    '`git push`',
    '{ git push; }',
    'env git push',
    'env -i FOO=1 git push',
    'xargs git push',
    'command git push',
    'exec git push',
    'nohup git push',
    'time git push',
    'git -c alias.p=push p',
    'git -c alias.p="push --force" p',
    'git "push"',
    'if true; then git push; fi',
    'gh pr create',
    'gh pr create --title x',
    'gh pr merge 3',
    'gh api /x',
    'gh -R owner/repo pr create',
    '/usr/bin/gh api /user',
    'timeout 5 git push',
    'timeout -k 1 5 git push',
    'nice git push',
    'nice -n 10 git push',
    'nice -10 git push',
    'stdbuf -oL git push',
    'stdbuf -o L -e0 git push',
    'sudo git push',
    'sudo -E git push origin main',
    'sh -c "git push"',
    "bash -c 'cd x && git   push'",
    'eval "gh pr create"',
    'eval "gh  pr  merge 3"',
    'sh -c "gh api /x"',
    'echo "git push"',
  ])('blocks %j', (command) => {
    expect(blockedCommand(command)).not.toBeNull()
  })

  it.each([
    'git pushd',
    'echo gitpush',
    'gh apis',
    'git log --grep push',
    'git status',
    'git commit -m "push later"',
    'git -C x log',
    'git -c user.name=x commit -m y',
    'gh pr list',
    'gh pr view 3',
    'gh issue create',
    'ls',
    '',
  ])('does not block %j', (command) => {
    expect(blockedCommand(command)).toBeNull()
  })

  it('names what it blocked', () => {
    expect(blockedCommand('git push')).toBe('git push')
    expect(blockedCommand('gh pr merge 3')).toBe('gh pr merge')
    expect(blockedCommand('gh api /x')).toBe('gh api')
  })
})

describe('the tool_call handler', () => {
  type Handler = (ev: { toolName: string; input: { command?: unknown } }) => unknown
  function handler(): Handler {
    const on = vi.fn()
    register({ on })
    expect(on).toHaveBeenCalledWith('tool_call', expect.any(Function))
    return on.mock.calls[0][1] as Handler
  }

  it('blocks a bash push with a reason that says where to push from', () => {
    const result = handler()({ toolName: 'bash', input: { command: 'git push origin main' } }) as { block: boolean; reason: string }
    expect(result.block).toBe(true)
    expect(result.reason).toContain('git push is not allowed here')
    expect(result.reason).toContain('Push from your own terminal')
  })

  it('lets other bash commands through', () => {
    expect(handler()({ toolName: 'bash', input: { command: 'ls' } })).toBeUndefined()
  })

  it('ignores other tools and non-string commands', () => {
    expect(handler()({ toolName: 'read', input: { command: 'git push' } })).toBeUndefined()
    expect(handler()({ toolName: 'bash', input: { command: 42 } })).toBeUndefined()
    expect(handler()({ toolName: 'bash', input: {} })).toBeUndefined()
  })
})
