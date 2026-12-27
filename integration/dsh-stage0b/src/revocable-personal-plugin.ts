/**
 * Out-of-tree DeepSeek Harness Cordis plugin (`dsh-community-personal-lifecycle`)
 * layered directly atop real `@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-agent-loop`,
 * `@deepseek-ai/dsh-tools`, and `@deepseek-ai/dsh-workspace` (0.4.0-rc.1).
 *
 * Lives 100% outside `packages/core/*` and mutates zero upstream files.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workspace'

export type InstanceId = string

export type PersonalInstanceState = 'ACTIVE' | 'EMERGENCY_FROZEN' | 'DISPOSED' | 'DESTROYED'

export interface PersonalInstanceRecord {
  readonly instanceId: InstanceId
  readonly sessionId: SessionId
  readonly userId: string
  readonly blueprintId: string
  readonly allowedTools: readonly string[]
  readonly revokedTools: Set<string>
  generation: number
  state: PersonalInstanceState
}

export type CasBumpResult =
  | { readonly status: 'bumped'; readonly generation: number }
  | { readonly status: 'duplicate'; readonly generation: number }
  | { readonly status: 'conflict'; readonly currentGeneration: number; readonly currentState: PersonalInstanceState }
  | { readonly status: 'destroyed'; readonly generation: number }

export interface DerivePersonalInstanceOptions {
  readonly userId: string
  readonly blueprintId: string
  readonly allowedTools: readonly string[]
  readonly sessionId?: string
  readonly cwd?: string
  readonly model?: { readonly provider: string; readonly model: string }
}

export interface DerivedPersonalInstance {
  readonly record: PersonalInstanceRecord
  readonly handle: AgentHandle
}

export interface RevocablePersonalPluginConfig {
  /** Optional disk path for persisting session->instance mappings and DESTROYED tombstones across restarts. */
  readonly ledgerPath?: string
  /** Optional async external resource cleaner invoked during `workspace/session-stop`. */
  readonly onExternalCleanup?: (sessionId: SessionId, instanceId: InstanceId) => Promise<void>
}

interface PersistedLedger {
  sessionToInstance: Record<string, InstanceId>
  tombstones: Record<string, { readonly instanceId: InstanceId; readonly sealedAtMs: number }>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    personalLifecycle: RevocablePersonalPlugin
  }
}

export class RevocablePersonalPlugin extends Service {
  static inject = ['agents', 'tools']

  private readonly ledgerPath: string | undefined
  private readonly onExternalCleanup:
    | ((sessionId: SessionId, instanceId: InstanceId) => Promise<void>)
    | undefined
  private readonly instances = new Map<InstanceId, PersonalInstanceRecord>()
  private readonly sessionToInstance = new Map<SessionId, InstanceId>()
  private readonly handles = new Map<InstanceId, AgentHandle>()
  private readonly appliedOps = new Map<string, number>()
  private readonly generationAbortControllers = new Map<InstanceId, AbortController>()
  private readonly tombstones = new Map<SessionId, { readonly instanceId: InstanceId; readonly sealedAtMs: number }>()

  constructor(ctx: Context, config: RevocablePersonalPluginConfig = {}) {
    super(ctx, 'personalLifecycle')
    this.ledgerPath = config.ledgerPath
    this.onExternalCleanup = config.onExternalCleanup
    this.loadLedger()

    // Integrate with DeepSeek Harness 0.4.0-rc.1 `WorkspaceRegistry` permanent-deletion events:
    // - `workspace/session-stop` is awaited (up to `deleteReleaseTimeoutMs`), so our plugin can
    //   revoke leases, dispose the live agent handle, and finish async external cleanup cleanly.
    // - `workspace/session-deleted` seals the immutable DESTROYED tombstone to disk.
    ctx.on('workspace/session-stop', async ({ sessionIds }) => {
      for (const sessionId of sessionIds) {
        const instanceId = this.sessionToInstance.get(sessionId)
        if (instanceId === undefined) continue
        const rec = this.instances.get(instanceId)
        if (rec !== undefined && rec.state !== 'DESTROYED') {
          this.bumpGeneration({
            instanceId,
            expectedGeneration: rec.generation,
            operationId: `workspace-stop:${sessionId}`,
          })
        }
        await this.disposeInstance(instanceId)
        if (this.onExternalCleanup !== undefined) {
          await this.onExternalCleanup(sessionId, instanceId)
        }
      }
    })

    ctx.on('workspace/session-deleted', ({ sessionIds }) => {
      for (const sessionId of sessionIds) {
        const instanceId = this.sessionToInstance.get(sessionId)
        if (instanceId !== undefined) {
          this.sealTombstone(sessionId, instanceId)
        }
      }
    })
  }

  private loadLedger(): void {
    if (this.ledgerPath === undefined || !existsSync(this.ledgerPath)) return
    const raw = JSON.parse(readFileSync(this.ledgerPath, 'utf8')) as PersistedLedger
    for (const [sid, iid] of Object.entries(raw.sessionToInstance)) {
      this.sessionToInstance.set(brandString<SessionId>(sid), iid)
    }
    for (const [sid, entry] of Object.entries(raw.tombstones)) {
      this.tombstones.set(brandString<SessionId>(sid), entry)
    }
  }

  private saveLedger(): void {
    if (this.ledgerPath === undefined) return
    const payload: PersistedLedger = {
      sessionToInstance: Object.fromEntries(this.sessionToInstance.entries()),
      tombstones: Object.fromEntries(this.tombstones.entries()),
    }
    mkdirSync(dirname(this.ledgerPath), { recursive: true })
    writeFileSync(this.ledgerPath, JSON.stringify(payload, null, 2), 'utf8')
  }

  isTombstoned(sessionId: SessionId): boolean {
    return this.tombstones.has(sessionId)
  }

  sealTombstone(sessionId: SessionId, instanceId: InstanceId): void {
    const rec = this.instances.get(instanceId)
    if (rec !== undefined) {
      rec.state = 'DESTROYED'
    }
    this.sessionToInstance.set(sessionId, instanceId)
    if (!this.tombstones.has(sessionId)) {
      this.tombstones.set(sessionId, { instanceId, sealedAtMs: Date.now() })
    }
    this.saveLedger()
  }

  getInstance(instanceId: InstanceId): PersonalInstanceRecord | undefined {
    return this.instances.get(instanceId)
  }

  getInstanceBySession(sessionId: SessionId): PersonalInstanceRecord | undefined {
    const id = this.sessionToInstance.get(sessionId)
    return id === undefined ? undefined : this.instances.get(id)
  }

  getGenerationSignal(instanceId: InstanceId): AbortSignal {
    let ctrl = this.generationAbortControllers.get(instanceId)
    if (ctrl === undefined) {
      ctrl = new AbortController()
      this.generationAbortControllers.set(instanceId, ctrl)
    }
    return ctrl.signal
  }

  /**
   * Derives an isolated personal agent on real `ctx.agents.create()` using
   * DSH's pre-publication `setup(agentCtx, agent)` hook so tool allowlists and
   * scoped `tools/pre-execute` + `tools/execute` PEP interceptors bind BEFORE
   * `agent/created` fires.
   */
  async deriveInstance(options: DerivePersonalInstanceOptions): Promise<DerivedPersonalInstance> {
    const instanceId = `inst-${options.blueprintId}-${randomUUID().slice(0, 8)}`
    const sessionId = brandString<SessionId>(options.sessionId ?? `sess-${instanceId}`)

    if (this.isTombstoned(sessionId)) {
      throw new Error(`anti-resurrection tombstone guard: session "${sessionId}" is DESTROYED`)
    }

    const record: PersonalInstanceRecord = {
      instanceId,
      sessionId,
      userId: options.userId,
      blueprintId: options.blueprintId,
      allowedTools: [...options.allowedTools],
      revokedTools: new Set<string>(),
      generation: 1,
      state: 'ACTIVE',
    }

    const handle = await this.ctx.agents.create({
      sessionId,
      ...options.cwd === undefined ? {} : { cwd: options.cwd },
      ...options.model === undefined ? {} : { agentOptions: options.model },
      setup: (agentCtx, _agent: Agent) => {
        // 1. Bind per-instance allowlist on the real scoped agent context BEFORE publication.
        //    DSH's native `restrict({ allow })` masks ungranted global tools as nonexistent while
        //    still allowing instance-local tools registered directly on `agent.ctx.tools`.
        agentCtx.tools.restrict({ allow: record.allowedTools })

        // 2. Bind scoped `tools/pre-execute` PEP waterfall on real DSH ToolRuntime for dynamic
        //    lifecycle state & per-tool CAS revocations.
        agentCtx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
          if (record.state !== 'ACTIVE') {
            return { kind: 'deny', reason: `instance "${instanceId}" is ${record.state}` }
          }
          if (record.revokedTools.has(exec.name)) {
            return {
              kind: 'deny',
              reason: `tool "${exec.name}" revoked on instance "${instanceId}" (gen=${record.generation})`,
            }
          }
          if (exec.signal.aborted) {
            return { kind: 'cancel' }
          }
          return next()
        })

        // 3. Re-verify state & revocations immediately before tool body dispatch (anti-TOCTOU
        //    even if revocation raced between an async pre-execute gate settling and dispatch).
        agentCtx.on('tools/execute', async (exec, next) => {
          if (record.state !== 'ACTIVE' || record.revokedTools.has(exec.name)) {
            return {
              content: [{
                type: 'text',
                text: `Error: tool "${exec.name}" blocked at dispatch (instance "${instanceId}" state=${record.state}, gen=${record.generation})`,
              }],
              isError: true,
            }
          }
          return next()
        })

        return {
          commit: () => {
            this.instances.set(instanceId, record)
            this.sessionToInstance.set(sessionId, instanceId)
            this.generationAbortControllers.set(instanceId, new AbortController())
            this.saveLedger()
          },
        }
      },
    })

    this.handles.set(instanceId, handle)
    return { record, handle }
  }

  /**
   * Wrapper-enforced resume: rejects tombstoned sessions when callers go through
   * `ctx.personalLifecycle.resumeInstance()`, whereas direct `ctx.agents.resume()`
   * still bypasses this check until DSH provides a pre-activation admission hook.
   */
  async resumeInstance(sessionId: SessionId): Promise<AgentHandle> {
    if (this.isTombstoned(sessionId)) {
      throw new Error(`anti-resurrection tombstone guard: session "${sessionId}" is DESTROYED`)
    }
    return this.ctx.agents.resume({ resumeSessionId: sessionId })
  }

  /**
   * Atomic CAS generation bump with idempotent `operationId` and immediate
   * AbortController rotation (installs fresh controller before aborting the
   * superseded one; captures `committedGeneration` before firing listeners).
   */
  bumpGeneration(params: {
    readonly instanceId: InstanceId
    readonly expectedGeneration: number
    readonly operationId: string
  }): CasBumpResult {
    const opKey = JSON.stringify([params.instanceId, params.operationId])
    const prior = this.appliedOps.get(opKey)
    if (prior !== undefined) {
      return { status: 'duplicate', generation: prior }
    }
    const rec = this.instances.get(params.instanceId)
    if (rec === undefined) {
      return { status: 'conflict', currentGeneration: 0, currentState: 'DESTROYED' }
    }
    if (rec.state === 'DESTROYED') {
      return { status: 'destroyed', generation: rec.generation }
    }
    if (rec.generation !== params.expectedGeneration) {
      return { status: 'conflict', currentGeneration: rec.generation, currentState: rec.state }
    }

    const committedGeneration = rec.generation + 1
    rec.generation = committedGeneration
    this.appliedOps.set(opKey, committedGeneration)

    const previousCtrl = this.generationAbortControllers.get(params.instanceId)
    this.generationAbortControllers.set(params.instanceId, new AbortController())
    previousCtrl?.abort(new Error(`generation ${params.expectedGeneration} revoked`))

    return { status: 'bumped', generation: committedGeneration }
  }

  /**
   * Fine-grained single-tool revocation via CAS `generation + 1`.
   * Immediately blocks subsequent calls to `toolName` on real `tools/pre-execute`
   * without affecting other tools or sibling instances.
   */
  revokeTool(params: {
    readonly instanceId: InstanceId
    readonly toolName: string
    readonly expectedGeneration: number
    readonly operationId: string
  }): CasBumpResult {
    const rec = this.instances.get(params.instanceId)
    if (rec === undefined) {
      return { status: 'conflict', currentGeneration: 0, currentState: 'DESTROYED' }
    }
    if (rec.state === 'DESTROYED') {
      return { status: 'destroyed', generation: rec.generation }
    }
    const cas = this.bumpGeneration({
      instanceId: params.instanceId,
      expectedGeneration: params.expectedGeneration,
      operationId: params.operationId,
    })
    if (cas.status === 'bumped' || cas.status === 'duplicate') {
      rec.revokedTools.add(params.toolName)
    }
    return cas
  }

  /** Emergency freeze: atomically bumps generation, aborts in-flight calls, and blocks all tools. */
  emergencyFreeze(instanceId: InstanceId, operationId: string): CasBumpResult {
    const rec = this.instances.get(instanceId)
    if (rec === undefined) {
      return { status: 'conflict', currentGeneration: 0, currentState: 'DESTROYED' }
    }
    if (rec.state === 'DESTROYED') {
      return { status: 'destroyed', generation: rec.generation }
    }
    const cas = this.bumpGeneration({
      instanceId,
      expectedGeneration: rec.generation,
      operationId,
    })
    const refreshed = this.instances.get(instanceId)
    if (refreshed === undefined || refreshed.state === 'DESTROYED') {
      return { status: 'destroyed', generation: refreshed?.generation ?? rec.generation }
    }
    if (cas.status === 'bumped' || cas.status === 'duplicate') {
      refreshed.state = 'EMERGENCY_FROZEN'
    }
    return cas
  }

  async disposeInstance(instanceId: InstanceId): Promise<void> {
    const handle = this.handles.get(instanceId)
    const record = this.instances.get(instanceId)
    if (handle !== undefined) {
      await handle.dispose()
      this.handles.delete(instanceId)
    }
    if (record !== undefined && record.state !== 'DESTROYED') {
      record.state = 'DISPOSED'
    }
  }
}
