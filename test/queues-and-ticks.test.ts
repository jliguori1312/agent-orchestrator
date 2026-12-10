import { execFileSync, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '..')
const scriptsDir = path.join(repoRoot, 'scripts')

const tempDirs: string[] = []

const createLocalBareOrigin = (dir: string) => {
  const bareDir = path.join(dir, 'origin.git')
  const seedDir = path.join(dir, 'seed')
  execFileSync('git', ['init', '--bare', '-b', 'main', bareDir], { encoding: 'utf8' })
  execFileSync('git', ['init', '-b', 'main', seedDir], { encoding: 'utf8' })
  execFileSync('git', ['-C', seedDir, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', seedDir, 'config', 'user.name', 'Test'])
  fs.writeFileSync(path.join(seedDir, 'README.md'), 'initial\n')
  execFileSync('git', ['-C', seedDir, 'add', '.'])
  execFileSync('git', ['-C', seedDir, 'commit', '-m', 'init'])
  execFileSync('git', ['-C', seedDir, 'remote', 'add', 'origin', bareDir])
  execFileSync('git', ['-C', seedDir, 'push', '-u', 'origin', 'main'])

  const pushCommit = (filename: string, content: string, message: string) => {
    fs.writeFileSync(path.join(seedDir, filename), content)
    execFileSync('git', ['-C', seedDir, 'add', filename])
    execFileSync('git', ['-C', seedDir, 'commit', '-m', message])
    execFileSync('git', ['-C', seedDir, 'push', 'origin', 'main'])
    return execFileSync('git', ['-C', seedDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  }

  return { bareDir, pushCommit }
}

const sha256 = (value: string) =>
  crypto.createHash('sha256').update(`${value}\n`).digest('hex')

const sha256Exact = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex')

const makeFixtureEnv = (options: {
  queueMode?: 'project' | 'label'
  projectItems?: unknown[]
  issues?: Record<number, { state: string; body: string; author: { login: string; is_bot?: boolean } }>
  comments?: Record<number, Array<{ user: { login: string }; body: string }>>
  eligibleIssues?: Array<{ number: number; createdAt: string; labels: Array<{ name: string }> }>
  openPrs?: Array<{ number: number; author: { login: string }; headRefName: string; body: string }>
  maxOpenPrs?: number
  paseoRoles?: Record<string, Record<string, string>>
  paseoConfig?: Record<string, unknown>
  useCredentialDir?: boolean
  paseoHost?: string
  paseoRunOutput?: string
  paseoRunStderr?: string
  paseoRunExitCode?: number
  paseoAgents?: unknown[]
  paseoLsExitCode?: number
  agentStaleAfterMinutes?: number
  seedLocalOrigin?: boolean
}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-queues-'))
  tempDirs.push(dir)

  const localOrigin = options.seedLocalOrigin ? createLocalBareOrigin(dir) : null

  const binDir = path.join(dir, 'bin')
  fs.mkdirSync(binDir, { recursive: true })

  let paseoConfigPath = ''
  let credentialsDir = ''
  if (options.paseoConfig) {
    if (options.useCredentialDir) {
      credentialsDir = path.join(dir, 'creds')
      fs.mkdirSync(credentialsDir, { recursive: true })
      fs.writeFileSync(path.join(credentialsDir, 'paseo-config'), JSON.stringify(options.paseoConfig))
    } else {
      paseoConfigPath = path.join(dir, 'paseo-config.json')
      fs.writeFileSync(paseoConfigPath, JSON.stringify(options.paseoConfig))
    }
  }

  const statePath = path.join(dir, 'gh-state.json')
  const paseoLogPath = path.join(dir, 'paseo-calls.log')
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      projectItems: options.projectItems ?? [],
      issues: options.issues ?? {},
      comments: options.comments ?? {},
      eligibleIssues: options.eligibleIssues ?? [],
      openPrs: options.openPrs ?? [],
    }),
  )

  const fakeGh = `#!/usr/bin/env node
import fs from 'node:fs'
const state = JSON.parse(fs.readFileSync(${JSON.stringify(statePath)}, 'utf8'))
const args = process.argv.slice(2)
if (args[0] === 'project' && args[1] === 'item-list') {
  console.log(JSON.stringify({ items: state.projectItems }))
  process.exit(0)
}
if (args[0] === 'issue' && args[1] === 'view') {
  const issueNum = Number(args[2])
  console.log(JSON.stringify(state.issues[issueNum]))
  process.exit(0)
}
if (args[0] === 'issue' && args[1] === 'list') {
  console.log(JSON.stringify(state.eligibleIssues))
  process.exit(0)
}
if (args[0] === 'pr' && args[1] === 'list') {
  console.log(JSON.stringify(state.openPrs))
  process.exit(0)
}
if (args[0] === 'api') {
  const match = /issues\\/(\\d+)\\/comments/.exec(args[1] ?? '')
  const issueNum = match ? Number(match[1]) : 0
  const comments = state.comments[issueNum] ?? []
  const jqIndex = args.indexOf('--jq')
  if (jqIndex !== -1) {
    const jqExpr = args[jqIndex + 1] ?? ''
    const loginMatch = /login == "([^"]+)"/.exec(jqExpr)
    const targetLogin = loginMatch ? loginMatch[1] : ''
    const matched = comments.filter((entry) => entry.user.login === targetLogin)
    const last = matched.at(-1)
    console.log(last ? last.body : '')
    process.exit(0)
  }
  console.log(JSON.stringify(comments))
  process.exit(0)
}
console.error('unexpected gh args:', args.join(' '))
process.exit(1)
`
  fs.writeFileSync(path.join(binDir, 'gh'), fakeGh, { mode: 0o755 })

  const fakePaseo = `#!/usr/bin/env bash
printf '%s\n' "$*" >> ${JSON.stringify(paseoLogPath)}
for arg in "$@"; do
  if [[ "$arg" == "ls" ]]; then
    ${options.paseoLsExitCode ? `printf '%s\n' 'paseo ls failed' >&2; exit ${String(options.paseoLsExitCode)}` : `printf '%s\n' ${JSON.stringify(JSON.stringify(options.paseoAgents ?? []))}`}
    exit 0
  fi
done
if [[ "\${1:-}" == "run" ]]; then
  ${options.paseoRunStderr ? `printf '%s\\n' ${JSON.stringify(options.paseoRunStderr)} >&2` : ':'}
  ${options.paseoRunOutput ? `printf '%s\\n' ${JSON.stringify(options.paseoRunOutput)}` : ':'}
  exit ${String(options.paseoRunExitCode ?? 0)}
fi
`
  fs.writeFileSync(path.join(binDir, 'paseo'), fakePaseo, { mode: 0o755 })

  const hostConfigPath = path.join(dir, 'host.json')
  fs.writeFileSync(
    hostConfigPath,
    JSON.stringify({
      paseo: {
        host: options.paseoHost ?? '',
        config_path: paseoConfigPath,
        roles: options.paseoRoles ?? {
          triage: { provider: 'mock/fast', thinking: 'medium', mode: '', wait_timeout: '5m' },
          worker: { provider: 'mock/coder', thinking: 'high', mode: '', wait_timeout: '15m' },
        },
      },
      repos: [
        {
          slug: 'demo',
          repo: 'acme/demo',
          base_branch: 'main',
          clone_dir: path.join(dir, 'repos', 'demo'),
          triage_dir: path.join(dir, 'triage', 'demo'),
          queue: {
            mode: options.queueMode ?? 'project',
            project_owner: 'acme',
            project_number: 1,
            inbox_status: 'Inbox',
            todo_status: 'Todo',
            untriaged_label: 'untriaged',
            ready_label: 'agent/eligible',
            exclude_labels: ['kind/epic', 'needs-human'],
            triage_batch_limit: 3,
          },
          apps: {
            triage: {
              bot_login: 'demo-triage[bot]',
              app_id: '1',
              installation_id: '2',
              key_path: '/dev/null',
            },
            worker: {
              bot_login: 'demo-worker[bot]',
              app_id: '3',
              installation_id: '4',
              key_path: '/dev/null',
            },
          },
          guardrails: {
            protected_paths_file: 'scripts/agent/protected-paths.txt',
            max_diff_lines: 300,
            max_diff_files: 10,
            max_open_prs: options.maxOpenPrs ?? 2,
            agent_stale_after_minutes: options.agentStaleAfterMinutes ?? 20,
          },
          verify: {
            autonomous_command: 'pnpm test',
          },
        },
      ],
    }),
  )

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    GH_TOKEN: 'ghs_stub_token',
    ...(credentialsDir ? { CREDENTIALS_DIRECTORY: credentialsDir } : {}),
    ...(localOrigin ? { AGENT_ORCHESTRATOR_GIT_REMOTE_URL: localOrigin.bareDir } : {}),
  }

  return {
    hostConfigPath,
    paseoLogPath,
    cloneDir: path.join(dir, 'repos', 'demo'),
    localOrigin,
    env,
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('queue-triage & run-triage-tick', () => {
  it('filters Inbox issues by state, bot author, body hash, and human-edited marker', () => {
    const unchangedBody = 'already triaged body'
    const updatedBody = 'body edited after triage'
    const { hostConfigPath, env } = makeFixtureEnv({
      projectItems: [
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 10 } },
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 11 } },
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 12 } },
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 13 } },
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 14 } },
        { status: 'Todo', content: { type: 'Issue', repository: 'acme/demo', number: 15 } },
      ],
      issues: {
        10: { state: 'OPEN', body: unchangedBody, author: { login: 'alice' } },
        11: { state: 'OPEN', body: updatedBody, author: { login: 'alice' } },
        12: { state: 'OPEN', body: 'bot issue', author: { login: 'renovate[bot]', is_bot: true } },
        13: { state: 'OPEN', body: 'human took over', author: { login: 'alice' } },
        14: { state: 'OPEN', body: 'brand new issue', author: { login: 'bob' } },
      },
      comments: {
        10: [
          {
            user: { login: 'demo-triage[bot]' },
            body: `<!-- agent-triage:v1 body:${sha256(unchangedBody)} -->\nProposal`,
          },
        ],
        11: [
          {
            user: { login: 'demo-triage[bot]' },
            body: `<!-- agent-triage:v1 body:${sha256('old body')} -->\nOld proposal`,
          },
        ],
        13: [
          {
            user: { login: 'demo-triage[bot]' },
            body: 'Human edited and removed marker',
          },
        ],
      },
    })

    const result = spawnSync(
      path.join(scriptsDir, 'queue-triage'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim().split('\n')).toEqual(['11', '14'])
  })

  it('skips paseo completely when triage queue is empty', () => {
    const { hostConfigPath, paseoLogPath, env } = makeFixtureEnv({ projectItems: [] })

    const result = spawnSync(
      path.join(scriptsDir, 'run-triage-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('queue empty')
    expect(fs.existsSync(paseoLogPath)).toBe(false)
  })

  it('redacts GH_TOKEN in dry-run and resolves Paseo agentProfiles via CREDENTIALS_DIRECTORY', () => {
    const { hostConfigPath, paseoLogPath, env } = makeFixtureEnv({
      projectItems: [
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 42 } },
      ],
      issues: {
        42: { state: 'OPEN', body: 'new issue body', author: { login: 'alice' } },
      },
      paseoRoles: {
        triage: { profile: 'triage', wait_timeout: '8m' },
        worker: { profile: 'worker', wait_timeout: '20m' },
      },
      paseoConfig: {
        daemon: {
          agentProfiles: [
            {
              id: 'triage',
              name: 'Autonomous Triage',
              provider: 'mock-provider',
              model: 'fast-model',
              modeId: 'full-access',
              thinkingOptionId: 'medium',
            },
          ],
        },
      },
      useCredentialDir: true,
    })

    const dryResult = spawnSync(
      path.join(scriptsDir, 'run-triage-tick'),
      ['--config', hostConfigPath, '--repo', 'demo', '--dry-run'],
      { env, encoding: 'utf8' },
    )

    expect(dryResult.status, dryResult.stderr).toBe(0)
    expect(dryResult.stdout).toContain('--provider mock-provider')
    expect(dryResult.stdout).toContain('--model fast-model')
    expect(dryResult.stdout).toContain('--mode full-access')
    expect(dryResult.stdout).toContain('--thinking medium')
    expect(dryResult.stdout).toContain('GH_TOKEN=REDACTED')
    expect(dryResult.stdout).not.toContain('ghs_stub_token')
    expect(fs.existsSync(paseoLogPath)).toBe(false)

    const liveResult = spawnSync(
      path.join(scriptsDir, 'run-triage-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(liveResult.status, liveResult.stderr).toBe(0)
    const paseoCall = fs.readFileSync(paseoLogPath, 'utf8')
    expect(paseoCall).toContain('--provider mock-provider --model fast-model')
    expect(paseoCall).toContain('--env GH_TOKEN=ghs_stub_token')
  })

  it('fails loudly when configured Paseo agent profile is missing', () => {
    const { hostConfigPath, env } = makeFixtureEnv({
      projectItems: [
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 42 } },
      ],
      issues: {
        42: { state: 'OPEN', body: 'new issue body', author: { login: 'alice' } },
      },
      paseoRoles: {
        triage: { profile: 'does-not-exist' },
      },
      paseoConfig: { daemon: { agentProfiles: [] } },
    })

    const result = spawnSync(
      path.join(scriptsDir, 'run-triage-tick'),
      ['--config', hostConfigPath, '--repo', 'demo', '--dry-run'],
      { env, encoding: 'utf8' },
    )

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('paseo agent profile not found: does-not-exist')
  })

  it('skips issues whose triage marker matches exact body SHA-256 without trailing newline', () => {
    const body = 'exact body without extra newline'
    const { hostConfigPath, env } = makeFixtureEnv({
      projectItems: [
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 50 } },
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 51 } },
      ],
      issues: {
        50: { state: 'OPEN', body, author: { login: 'alice' } },
        51: { state: 'OPEN', body: 'untriaged issue', author: { login: 'bob' } },
      },
      comments: {
        50: [
          {
            user: { login: 'demo-triage[bot]' },
            body: `<!-- agent-triage:v1 body:${sha256Exact(body)} -->\nProposal`,
          },
        ],
      },
    })

    const result = spawnSync(
      path.join(scriptsDir, 'queue-triage'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim().split('\n')).toEqual(['51'])
  })

  it('archives the Paseo workspace on success (falling back to agent archive) and leaves failures unarchived', () => {
    const agentUuid = '5afc7ac0-5c0f-49fd-811f-ee579104e878'
    const workspaceId = 'wks_11223344aabbccdd'

    const wsEnv = makeFixtureEnv({
      paseoHost: '10.0.0.2:6767',
      paseoRunStderr: `Created workspace ${workspaceId} - triage`,
      paseoRunOutput: `AGENT ID STATUS\n${agentUuid} completed`,
      projectItems: [
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 60 } },
      ],
      issues: {
        60: { state: 'OPEN', body: 'needs triage', author: { login: 'alice' } },
      },
    })

    const wsResult = spawnSync(
      path.join(scriptsDir, 'run-triage-tick'),
      ['--config', wsEnv.hostConfigPath, '--repo', 'demo'],
      { env: wsEnv.env, encoding: 'utf8' },
    )

    expect(wsResult.status, wsResult.stderr).toBe(0)
    const wsLog = fs.readFileSync(wsEnv.paseoLogPath, 'utf8')
    expect(wsLog).toContain(`workspace archive --host 10.0.0.2:6767 ${workspaceId}`)
    expect(wsLog).not.toContain('--force')

    const fallbackEnv = makeFixtureEnv({
      paseoHost: '10.0.0.2:6767',
      paseoRunOutput: `AGENT ID STATUS\n${agentUuid} completed`,
      projectItems: [
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 62 } },
      ],
      issues: {
        62: { state: 'OPEN', body: 'needs triage', author: { login: 'alice' } },
      },
    })

    const fallbackResult = spawnSync(
      path.join(scriptsDir, 'run-triage-tick'),
      ['--config', fallbackEnv.hostConfigPath, '--repo', 'demo'],
      { env: fallbackEnv.env, encoding: 'utf8' },
    )

    expect(fallbackResult.status, fallbackResult.stderr).toBe(0)
    const fallbackLog = fs.readFileSync(fallbackEnv.paseoLogPath, 'utf8')
    expect(fallbackLog).toContain(`archive --host 10.0.0.2:6767 ${agentUuid}`)

    const failEnv = makeFixtureEnv({
      paseoHost: '10.0.0.2:6767',
      paseoRunStderr: `Created workspace ${workspaceId} - triage\nfatal error`,
      paseoRunOutput: `${agentUuid} failed`,
      paseoRunExitCode: 1,
      projectItems: [
        { status: 'Inbox', content: { type: 'Issue', repository: 'acme/demo', number: 61 } },
      ],
      issues: {
        61: { state: 'OPEN', body: 'needs triage', author: { login: 'alice' } },
      },
    })

    const failResult = spawnSync(
      path.join(scriptsDir, 'run-triage-tick'),
      ['--config', failEnv.hostConfigPath, '--repo', 'demo'],
      { env: failEnv.env, encoding: 'utf8' },
    )

    expect(failResult.status).toBe(1)
    expect(failResult.stdout).toContain('fatal error')
    const failLog = fs.readFileSync(failEnv.paseoLogPath, 'utf8')
    expect(failLog).not.toContain('archive ')
  })
})

describe('queue-worker & run-worker-tick', () => {
  it('enforces WIP cap on open bot PRs', () => {
    const { hostConfigPath, paseoLogPath, env } = makeFixtureEnv({
      maxOpenPrs: 2,
      openPrs: [
        { number: 100, author: { login: 'demo-worker[bot]' }, headRefName: 'agent/issue-1', body: '' },
        { number: 101, author: { login: 'demo-worker[bot]' }, headRefName: 'agent/issue-2', body: '' },
      ],
      projectItems: [
        { status: 'Todo', content: { type: 'Issue', repository: 'acme/demo', number: 20 } },
      ],
      eligibleIssues: [
        { number: 20, createdAt: '2026-12-01T00:00:00Z', labels: [{ name: 'agent/eligible' }] },
      ],
    })

    const result = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).toContain('WIP cap reached')
    expect(fs.existsSync(paseoLogPath)).toBe(false)
  })

  it('picks oldest eligible Todo issue, syncs worker clone to latest origin/main, runs worktree, and force-archives workspace', () => {
    const workspaceId = 'wks_23c2c6ef59bf7802'
    const agentUuid = '1e8486de-72b5-4613-926b-bdb5e0824eca'
    const { hostConfigPath, paseoLogPath, cloneDir, localOrigin, env } = makeFixtureEnv({
      seedLocalOrigin: true,
      paseoHost: '10.0.0.2:6767',
      paseoRunStderr: `Created workspace ${workspaceId} - agent/issue-23`,
      paseoRunOutput: `${agentUuid} completed`,
      openPrs: [
        {
          number: 99,
          author: { login: 'demo-worker[bot]' },
          headRefName: 'agent/issue-21',
          body: 'Closes #21',
        },
      ],
      projectItems: [
        { status: 'Todo', content: { type: 'Issue', repository: 'acme/demo', number: 20 } },
        { status: 'Todo', content: { type: 'Issue', repository: 'acme/demo', number: 21 } },
        { status: 'Backlog', content: { type: 'Issue', repository: 'acme/demo', number: 22 } },
        { status: 'Todo', content: { type: 'Issue', repository: 'acme/demo', number: 23 } },
      ],
      eligibleIssues: [
        {
          number: 20,
          createdAt: '2026-12-01T00:00:00Z',
          labels: [{ name: 'agent/eligible' }, { name: 'kind/epic' }],
        },
        {
          number: 21,
          createdAt: '2026-12-02T00:00:00Z',
          labels: [{ name: 'agent/eligible' }],
        },
        {
          number: 22,
          createdAt: '2026-12-03T00:00:00Z',
          labels: [{ name: 'agent/eligible' }],
        },
        {
          number: 23,
          createdAt: '2026-12-04T00:00:00Z',
          labels: [{ name: 'agent/eligible' }],
        },
      ],
    })

    // First tick seeds clone_dir automatically from origin/main
    const firstResult = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )
    expect(firstResult.status, firstResult.stderr).toBe(0)

    // Push a new commit upstream, then run another tick and verify origin/main is refreshed
    const latestSha = localOrigin?.pushCommit('latest.txt', 'fresh main\n', 'feat: upstream update')
    const secondResult = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(secondResult.status, secondResult.stderr).toBe(0)
    const syncedOriginSha = execFileSync('git', ['-C', cloneDir, 'rev-parse', 'origin/main'], {
      encoding: 'utf8',
    }).trim()
    expect(syncedOriginSha).toBe(latestSha)

    const paseoCall = fs.readFileSync(paseoLogPath, 'utf8')
    expect(paseoCall).toContain('--new-workspace worktree')
    expect(paseoCall).toContain('--new-branch agent/issue-23')
    expect(paseoCall).toContain('--provider mock/coder')
    expect(paseoCall).toContain('--env GH_TOKEN=ghs_stub_token')
    expect(paseoCall).toContain(`workspace archive --host 10.0.0.2:6767 --force ${workspaceId}`)
  })

  it('resolves worker Paseo profile with slash-containing model ID and redacts dry-run token', () => {
    const { hostConfigPath, paseoLogPath, env } = makeFixtureEnv({
      projectItems: [
        { status: 'Todo', content: { type: 'Issue', repository: 'acme/demo', number: 30 } },
      ],
      eligibleIssues: [
        { number: 30, createdAt: '2026-12-01T00:00:00Z', labels: [{ name: 'agent/eligible' }] },
      ],
      paseoRoles: {
        worker: { profile: 'worker', wait_timeout: '25m' },
      },
      paseoConfig: {
        daemon: {
          agentProfiles: [
            {
              id: 'worker',
              name: 'Autonomous Worker',
              provider: 'mock-runner',
              model: 'upstream/coding-model',
              thinkingOptionId: 'high',
            },
          ],
        },
      },
    })

    const dryResult = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo', '--dry-run'],
      { env, encoding: 'utf8' },
    )

    expect(dryResult.status, dryResult.stderr).toBe(0)
    expect(dryResult.stdout).toContain('--provider mock-runner')
    expect(dryResult.stdout).toContain('--model upstream/coding-model')
    expect(dryResult.stdout).toContain('--thinking high')
    expect(dryResult.stdout).toContain('GH_TOKEN=REDACTED')
    expect(dryResult.stdout).not.toContain('ghs_stub_token')
    expect(fs.existsSync(paseoLogPath)).toBe(false)
  })

  // Agents returned by `paseo ls` for the duplicate-agent guard. The fake
  // paseo ignores --label filters server-side, so these also exercise the
  // client-side label/status filtering in find_running_worker_agents.
  const workerAgent = (overrides: Record<string, unknown>) => ({
    id: 'aaaaaaaa-1111-4111-8111-111111111111',
    status: 'running',
    archivedAt: null,
    updatedAt: new Date().toISOString(),
    labels: { track: 'autonomous-worker', repo: 'demo', issue: '40' },
    ...overrides,
  })

  const issue40Fixture = (
    paseoAgents: unknown[],
    extra: { paseoLsExitCode?: number; seedLocalOrigin?: boolean } = {},
  ) =>
    makeFixtureEnv({
      projectItems: [
        { status: 'Todo', content: { type: 'Issue', repository: 'acme/demo', number: 40 } },
      ],
      eligibleIssues: [
        { number: 40, createdAt: '2026-12-01T00:00:00Z', labels: [{ name: 'agent/eligible' }] },
      ],
      paseoHost: '10.0.0.2:6767',
      paseoAgents,
      ...extra,
    })

  it('skips the tick when a fresh worker agent is already running for the issue', () => {
    const agentId = 'aaaaaaaa-1111-4111-8111-111111111111'
    const { hostConfigPath, paseoLogPath, env } = issue40Fixture([workerAgent({})])

    const result = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`agent(s) ${agentId} already running for #40; skipping tick`)
    const paseoLog = fs.readFileSync(paseoLogPath, 'utf8')
    expect(paseoLog).toContain('ls -g --all --background --json')
    expect(paseoLog).toContain('--label issue=40')
    expect(paseoLog).not.toContain('--new-workspace')
    expect(paseoLog).not.toContain('stop ')
  })

  it('stops a stale running worker agent and skips the tick without spawning a replacement', () => {
    const agentId = 'bbbbbbbb-2222-4222-8222-222222222222'
    const stale = workerAgent({
      id: agentId,
      updatedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    })
    const { hostConfigPath, paseoLogPath, env } = issue40Fixture([stale])

    const result = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`stopping stale agent ${agentId} for #40`)
    expect(result.stdout).toContain('next tick will retry')
    const paseoLog = fs.readFileSync(paseoLogPath, 'utf8')
    expect(paseoLog).toContain(`stop --host 10.0.0.2:6767 ${agentId}`)
    expect(paseoLog).not.toContain('--new-workspace')
  })

  it('ignores closed, archived, and other-issue agents and proceeds with the tick', () => {
    const { hostConfigPath, paseoLogPath, env } = issue40Fixture(
      [
        workerAgent({ id: 'cccccccc-3333-4333-8333-333333333333', status: 'closed' }),
        workerAgent({
          id: 'dddddddd-4444-4444-8444-444444444444',
          archivedAt: '2026-12-10T00:00:00Z',
        }),
        workerAgent({
          id: 'eeeeeeee-5555-4555-8555-555555555555',
          labels: { track: 'autonomous-worker', repo: 'demo', issue: '999' },
        }),
      ],
      { seedLocalOrigin: true },
    )

    const result = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status, result.stderr).toBe(0)
    const paseoLog = fs.readFileSync(paseoLogPath, 'utf8')
    expect(paseoLog).toContain('--new-workspace worktree')
    expect(paseoLog).toContain('--new-branch agent/issue-40')
    expect(paseoLog).not.toContain('stop ')
  })

  it('fails closed without spawning when the running-agent lookup fails', () => {
    const { hostConfigPath, paseoLogPath, env } = issue40Fixture([], { paseoLsExitCode: 1 })

    const result = spawnSync(
      path.join(scriptsDir, 'run-worker-tick'),
      ['--config', hostConfigPath, '--repo', 'demo'],
      { env, encoding: 'utf8' },
    )

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('failed to list running paseo agents for issue #40')
    const paseoLog = fs.readFileSync(paseoLogPath, 'utf8')
    expect(paseoLog).not.toContain('--new-workspace')
  })
})
