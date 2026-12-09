import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(import.meta.dirname, '..')
const checkScript = path.join(repoRoot, 'scripts', 'check-protected-paths')

const tempDirs: string[] = []

const createTempGitRepo = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-protected-'))
  tempDirs.push(dir)

  const git = (args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })

  git(['init', '-b', 'main'])
  git(['config', 'user.email', 'test@example.com'])
  git(['config', 'user.name', 'Test User'])

  fs.mkdirSync(path.join(dir, 'scripts', 'agent'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'scripts', 'agent', 'protected-paths.txt'),
    [
      '# Protected patterns',
      'apps/backend/src/migrations/**',
      'apps/backend/src/Modules/Billing/**',
      '.github/**',
      '**/worker-configuration.d.ts',
      '.env*',
      '',
    ].join('\n'),
  )
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'hello.ts'), 'export const ok = true\n')

  git(['add', '.'])
  git(['commit', '-m', 'init'])
  git(['checkout', '-b', 'agent/issue-1'])

  return { dir, git }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('scripts/check-protected-paths', () => {
  it('passes when only non-protected files change', () => {
    const { dir, git } = createTempGitRepo()
    fs.writeFileSync(path.join(dir, 'src', 'hello.ts'), 'export const ok = false\n')
    git(['add', '.'])
    git(['commit', '-m', 'feat: update hello'])

    const result = spawnSync(
      checkScript,
      ['--repo-dir', dir, '--base', 'main', '--head', 'HEAD'],
      { encoding: 'utf8' },
    )

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('no protected paths touched')
  })

  it.each([
    ['nested glob', 'apps/backend/src/migrations/2026_01.sql'],
    ['workflow dir', '.github/workflows/ci.yml'],
    ['double-star prefix', 'apps/web/worker-configuration.d.ts'],
    ['dotfile glob', '.env.local'],
  ])('fails on committed protected path (%s)', (_label, targetPath) => {
    const { dir, git } = createTempGitRepo()
    const fullPath = path.join(dir, targetPath)
    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    fs.writeFileSync(fullPath, 'changed\n')
    git(['add', '-f', targetPath])
    git(['commit', '-m', 'bad edit'])

    const result = spawnSync(
      checkScript,
      ['--repo-dir', dir, '--base', 'main', '--head', 'HEAD'],
      { encoding: 'utf8' },
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(targetPath)
  })

  it('catches untracked protected files when --include-worktree is passed', () => {
    const { dir } = createTempGitRepo()
    const targetPath = 'apps/backend/src/Modules/Billing/charge.ts'
    const fullPath = path.join(dir, targetPath)
    fs.mkdirSync(path.dirname(fullPath), { recursive: true })
    fs.writeFileSync(fullPath, 'export const charge = 1\n')

    const result = spawnSync(
      checkScript,
      ['--repo-dir', dir, '--base', 'main', '--head', 'HEAD', '--include-worktree'],
      { encoding: 'utf8' },
    )

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(targetPath)
  })
})
