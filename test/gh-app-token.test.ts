import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const repoRoot = path.resolve(import.meta.dirname, '..')
const tokenScript = path.join(repoRoot, 'scripts', 'gh-app-token')

const tempDirs: string[] = []
const servers: http.Server[] = []

const startMockGitHubApi = async (
  publicKeyPem: string,
  options?: { statusCode?: number; tokenPrefix?: string },
) => {
  let requestCount = 0
  let lastPath = ''
  let verifiedIss = ''

  const server = http.createServer((req, res) => {
    requestCount += 1
    lastPath = req.url ?? ''

    const auth = req.headers.authorization ?? ''
    const jwt = auth.replace(/^Bearer\s+/i, '')
    const parts = jwt.split('.')
    if (parts.length !== 3) {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'malformed jwt' }))
      return
    }

    const [headerB64, payloadB64, sigB64] = parts
    const verifier = crypto.createVerify('RSA-SHA256')
    verifier.update(`${headerB64}.${payloadB64}`)
    const valid = verifier.verify(publicKeyPem, Buffer.from(sigB64 ?? '', 'base64url'))
    if (!valid) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'bad signature' }))
      return
    }

    const payload = JSON.parse(
      Buffer.from(payloadB64 ?? '', 'base64url').toString('utf8'),
    ) as { iss: string; iat: number; exp: number }
    verifiedIss = payload.iss

    const statusCode = options?.statusCode ?? 201
    if (statusCode !== 201) {
      res.writeHead(statusCode, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ message: 'unauthorized' }))
      return
    }

    const expiresAt = new Date(Date.now() + 3600 * 1000).toISOString()
    res.writeHead(201, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        token: `${options?.tokenPrefix ?? 'ghs_test'}_${requestCount}`,
        expires_at: expiresAt,
      }),
    )
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  servers.push(server)
  const port = (server.address() as AddressInfo).port

  return {
    apiBase: `http://127.0.0.1:${port}`,
    stats: () => ({ requestCount, lastPath, verifiedIss }),
  }
}

afterEach(async () => {
  while (servers.length > 0) {
    const server = servers.pop()
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('scripts/gh-app-token', () => {
  it('mints a signed RS256 JWT, caches the token, and refreshes on --force', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-token-'))
    tempDirs.push(dir)

    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const keyPath = path.join(dir, 'app.pem')
    const cachePath = path.join(dir, 'token.cache')
    fs.writeFileSync(keyPath, privateKey, { mode: 0o600 })

    const api = await startMockGitHubApi(publicKey)
    const baseArgs = [
      '--app-id',
      '424242',
      '--installation-id',
      '989898',
      '--key-path',
      keyPath,
      '--cache',
      cachePath,
      '--api-base',
      api.apiBase,
    ]

    const first = await execFileAsync(tokenScript, baseArgs, { encoding: 'utf8' })
    expect(first.stdout.trim()).toBe('ghs_test_1')
    expect(api.stats()).toEqual({
      requestCount: 1,
      lastPath: '/app/installations/989898/access_tokens',
      verifiedIss: '424242',
    })

    const second = await execFileAsync(tokenScript, baseArgs, { encoding: 'utf8' })
    expect(second.stdout.trim()).toBe('ghs_test_1')
    expect(api.stats().requestCount).toBe(1)

    const forced = await execFileAsync(tokenScript, [...baseArgs, '--force'], {
      encoding: 'utf8',
    })
    expect(forced.stdout.trim()).toBe('ghs_test_2')
    expect(api.stats().requestCount).toBe(2)
  })

  it('exits non-zero without printing a token on HTTP failure', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-token-err-'))
    tempDirs.push(dir)

    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const keyPath = path.join(dir, 'app.pem')
    fs.writeFileSync(keyPath, privateKey, { mode: 0o600 })

    const api = await startMockGitHubApi(publicKey, { statusCode: 401 })

    let capturedStderr = ''
    try {
      await execFileAsync(
        tokenScript,
        [
          '--app-id',
          '424242',
          '--installation-id',
          '989898',
          '--key-path',
          keyPath,
          '--cache',
          path.join(dir, 'token.cache'),
          '--api-base',
          api.apiBase,
        ],
        { encoding: 'utf8' },
      )
      expect.unreachable('expected non-zero exit')
    } catch (error) {
      const execError = error as { stderr?: string; stdout?: string }
      capturedStderr = execError.stderr ?? ''
      expect(execError.stdout ?? '').toBe('')
    }

    expect(capturedStderr).toContain('HTTP 401')
  })
})
