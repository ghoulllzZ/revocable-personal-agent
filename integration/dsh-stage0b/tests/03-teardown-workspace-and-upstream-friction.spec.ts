import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { MemoryMediaPool, MemoryStorageBackend } from '../../packages/storage/storage-domain/tests/helpers/memory-backend.ts'
import {
  RevocablePersonalPlugin,
  type RevocablePersonalPluginConfig,
} from '../src/revocable-personal-plugin.ts'

const tempDirs: string[] = []
const activeContexts: Context[] = []

afterEach(async () => {
  for (const ctx of activeContexts.splice(0).reverse()) {
    await ctx.fiber.dispose()
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

async function mountPersistentDshHost(options: {
  readonly persistenceRoot: string
  readonly pluginConfig?: RevocablePersonalPluginConfig
  readonly withWorkspace?: boolean
  readonly storagePool?: MemoryMediaPool
}): Promise<Context> {
  const ctx = new Context()
  activeContexts.push(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(JsonlSessionPersistence, { root: options.persistenceRoot, compression: 'none' })
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  if (options.withWorkspace === true) {
    const pool = options.storagePool ?? new MemoryMediaPool()
    await ctx.plugin(Storage)
    ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
    const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
    ctx.storage.mount('domain', facility)
    ctx.provide('storageDomain', facility)
    await ctx.plugin(WorkspaceRegistry, { deleteReleaseTimeoutMs: 5_000 })
  }
  await ctx.plugin(RevocablePersonalPlugin, options.pluginConfig ?? {})
  return ctx
}

function makeTool(name: string): ToolDefinition {
  return {
    name,
    description: `Stage-0b teardown tool: ${name}`,
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute: async () => `ok:${name}`,
  }
}

describe('Stage-0b (real DeepSeek Harness 0.4.0-rc.1): Workspace Teardown & Upstream Core Friction Evidence', () => {
  it('[WORKS OUT-OF-TREE] integrates with 0.4.0-rc.1 WorkspaceRegistry.deleteSession() awaited workspace/session-stop and seals cross-restart tombstone', async () => {
    const root = await makeTempDir('dsh-stage0b-ws-')
    const sessionsDir = join(root, 'sessions')
    const workDir = join(root, 'workspace')
    const ledgerPath = join(root, 'ledger.json')
    await mkdir(workDir, { recursive: true })

    const cleanupLog: string[] = []
    const ctx1 = await mountPersistentDshHost({
      persistenceRoot: sessionsDir,
      withWorkspace: true,
      pluginConfig: {
        ledgerPath,
        onExternalCleanup: async (sessionId, instanceId) => {
          // Simulate real async external resource cleanup (sandbox / MCP teardown).
          await new Promise(resolve => setTimeout(resolve, 35))
          cleanupLog.push(`cleaned:${instanceId}:${sessionId}`)
        },
      },
    })
    ctx1.tools.register(makeTool('housing.search'))
    ctx1.tools.register(makeTool('expense.parse'))

    const workspace = await ctx1.workspaceRegistry.create(workDir)
    const housing = await ctx1.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: ['housing.search'],
      cwd: workDir,
    })
    const expense = await ctx1.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'expense',
      allowedTools: ['expense.parse'],
      cwd: workDir,
    })
    await workspace.attachSession(housing.record.sessionId)
    await workspace.attachSession(expense.record.sessionId)

    // Delete Housing A through real 0.4.0-rc.1 `WorkspaceRegistry.deleteSession()`:
    const deleted = await ctx1.workspaceRegistry.deleteSession(housing.record.sessionId)
    expect(deleted).toEqual([housing.record.sessionId])

    // `workspace/session-stop` was AWAITED until our async external cleanup completed!
    expect(cleanupLog).toEqual([`cleaned:${housing.record.instanceId}:${housing.record.sessionId}`])
    expect(housing.record.state).toBe('DESTROYED')
    expect(ctx1.personalLifecycle.isTombstoned(housing.record.sessionId)).toBe(true)
    expect(ctx1.agents.get(housing.record.sessionId)).toBeUndefined()

    // Sibling Reimbursement B remains alive and executable:
    expect(ctx1.agents.get(expense.record.sessionId)).toBe(expense.handle.agent)
    const siblingRes = await executeToolFixture(ctx1, {
      signal: new AbortController().signal,
      callId: brandString<ToolCallId>('call-sibling'),
      name: 'expense.parse',
      arguments: {},
      agent: expense.handle.agent,
    })
    expect(siblingRes.isError).not.toBe(true)

    // Restart into a brand-new DSH Context: persisted tombstone survives restart and blocks wrapper resume.
    await ctx1.fiber.dispose()
    activeContexts.pop()

    const ctx2 = await mountPersistentDshHost({
      persistenceRoot: sessionsDir,
      pluginConfig: { ledgerPath },
    })
    expect(ctx2.personalLifecycle.isTombstoned(housing.record.sessionId)).toBe(true)
    await expect(
      ctx2.personalLifecycle.resumeInstance(housing.record.sessionId),
    ).rejects.toThrow(/anti-resurrection tombstone guard/)
  })

  it('[UPSTREAM FRICTION #1] unmodified ctx.agents.resume() still revives a tombstoned session when storage retains it (no core admission guard)', async () => {
    const root = await makeTempDir('dsh-stage0b-friction1-')
    const sessionsDir = join(root, 'sessions')
    const ledgerPath = join(root, 'ledger.json')

    // Process 1: create persistent session, dispose handle, and seal plugin-side DESTROYED tombstone
    // (models lagging/external storage deletion, backup restore, or logical tombstone before storage GC).
    const ctx1 = await mountPersistentDshHost({
      persistenceRoot: sessionsDir,
      pluginConfig: { ledgerPath },
    })
    const housing = await ctx1.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: [],
    })
    const sid: SessionId = housing.record.sessionId
    // Commit one completed turn so real JsonlSessionPersistence materializes the session log on disk.
    housing.handle.agent.session.append('turn/start', { turn: 1 })
    housing.handle.agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await ctx1.personalLifecycle.disposeInstance(housing.record.instanceId)
    ctx1.personalLifecycle.sealTombstone(sid, housing.record.instanceId)

    await ctx1.fiber.dispose()
    activeContexts.pop()

    // Process 2: fresh DSH Context reloads persisted tombstone ledger.
    const ctx2 = await mountPersistentDshHost({
      persistenceRoot: sessionsDir,
      pluginConfig: { ledgerPath },
    })
    expect(ctx2.personalLifecycle.isTombstoned(sid)).toBe(true)

    // 1. Wrapper blocks it:
    await expect(ctx2.personalLifecycle.resumeInstance(sid)).rejects.toThrow(/anti-resurrection tombstone guard/)

    // 2. Direct `ctx.agents.resume()` on unmodified DSH 0.4.0-rc.1 BYPASSES the plugin tombstone and revives a live agent!
    //    (Also verifies 0.4.0-rc.1 removed legacy `createFromData(..., { mode: 'restore' })`, so `resume()` is the sole restore path.)
    const resurrected = await ctx2.agents.resume({ resumeSessionId: sid })
    try {
      expect(ctx2.agents.get(sid)).toBe(resurrected.agent)
    } finally {
      await resurrected.dispose()
    }
  })

  it('[UPSTREAM FRICTION #2] direct handle.dispose() resolves BEFORE async agent/disposed cleanup settles (fire-and-forget emit)', async () => {
    const root = await makeTempDir('dsh-stage0b-friction2-')
    const sessionsDir = join(root, 'sessions')

    const ctx = await mountPersistentDshHost({ persistenceRoot: sessionsDir })
    const housing = await ctx.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: [],
    })

    let asyncCleanupSettled = false
    let cleanupPromise: Promise<void> | undefined
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent.id === housing.handle.agent.id) {
        cleanupPromise = (async () => {
          await new Promise(resolve => setTimeout(resolve, 40))
          asyncCleanupSettled = true
        })()
        return cleanupPromise as unknown as void
      }
    })

    // Direct AgentHandle.dispose() (outside WorkspaceRegistry.deleteSession) returns immediately
    // without awaiting async `agent/disposed` listeners (`AgentRegistry.emitDisposed` is fire-and-forget):
    await housing.handle.dispose()
    expect(ctx.agents.get(housing.record.sessionId)).toBeUndefined()
    expect(asyncCleanupSettled).toBe(false)

    // Cleanup only finishes AFTER `handle.dispose()` has already returned:
    expect(cleanupPromise).toBeDefined()
    await cleanupPromise
    expect(asyncCleanupSettled).toBe(true)
  })
})

describe('Stage-0b ledger persistence', () => {
  it('replaces the ledger atomically and removes staging files even when rename fails', async () => {
    const root = await makeTempDir('dsh-ledger-')
    const ledgerPath = join(root, 'ledger.json')
    const previous = join(root, 'previous.json')
    const ctx = new Context()
    activeContexts.push(ctx)
    const plugin = new RevocablePersonalPlugin(ctx, { ledgerPath })
    plugin.sealTombstone(brandString<SessionId>('first'), 'one')
    const original = await readFile(ledgerPath, 'utf8')
    // A hard link still points at the old file after replacement, but sees any in-place writes.
    await link(ledgerPath, previous)
    plugin.sealTombstone(brandString<SessionId>('second'), 'two')
    expect(await readFile(previous, 'utf8')).toBe(original)
    expect(JSON.parse(await readFile(ledgerPath, 'utf8')).sessionToInstance).toEqual({ first: 'one', second: 'two' })

    await rm(ledgerPath)
    await mkdir(ledgerPath)
    expect(() => plugin.sealTombstone(brandString<SessionId>('third'), 'three')).toThrow()
    expect((await readdir(root)).sort()).toEqual(['ledger.json', 'previous.json'])
  })

  it('rejects malformed JSON and invalid ledger structures with the path before registering the service', async () => {
    const ledgerPath = join(await makeTempDir('dsh-corrupt-'), 'ledger.json')
    for (const contents of [
      '{', 'null', '{}',
      '{"sessionToInstance":[],"tombstones":{}}',
      '{"sessionToInstance":{"s":42},"tombstones":{}}',
      '{"sessionToInstance":{},"tombstones":[]}',
      '{"sessionToInstance":{"s":"i"},"tombstones":{"s":null}}',
      '{"sessionToInstance":{"s":"i"},"tombstones":{"s":{"instanceId":"i","sealedAtMs":"bad"}}}',
    ]) {
      await writeFile(ledgerPath, contents)
      const ctx = new Context()
      activeContexts.push(ctx)
      expect(() => new RevocablePersonalPlugin(ctx, { ledgerPath })).toThrow(`Failed to load ledger "${ledgerPath}"`)
      expect(ctx.personalLifecycle).toBeUndefined()
      expect(await readFile(ledgerPath, 'utf8')).toBe(contents)
    }
  })
})
