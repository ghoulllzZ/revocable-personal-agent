/**
 * Minimal local contract simulator modeling verified DeepSeek Harness (9e7a095) seams:
 * - packages/core/agent/src/index.ts (`AgentRegistry`, `AgentSetup`, `AgentSetupCommit`,
 *   `CreateAgentOptions`, `ResumeAgentOptions`, `CreateAgentFromDataOptions`, `AgentHandle`)
 * - packages/core/tools/src/events.ts (`tools/pre-execute`, `tools/execute`, `tools/post-execute`)
 * - packages/core/tools/src/contracts.ts (`PreToolDecision` with `kind: 'allow' | 'deny' | 'cancel' | 'ask'`)
 * - packages/interaction/user-approval/src/index.ts (`ctx.approval.request()` turn-open guard)
 *
 * Intentional Stage-0a simplifications (full DSH integration is Stage-0b):
 * - `SessionData` is modeled by `SessionId` rather than a file-backed DSH SessionStore handle.
 * - Cordis event registration is narrowed to `on('tools/pre-execute', listener)`.
 * - `InTurnApprovalService` models the turn-enclosed invariant of `ctx.approval.request()`.
 */

export type SessionId = string

export interface Agent {
  readonly id: SessionId
  readonly ctx: AgentScopedContext
}

export interface AgentHandle {
  readonly agent: Agent
  dispose(): Promise<void>
}

export interface AgentSetupCommit {
  commit(): void
}

export type AgentSetup = (
  agentCtx: AgentScopedContext,
  agent: Agent,
) => AgentSetupCommit | Promise<AgentSetupCommit | void> | void

export interface CreateAgentOptions {
  readonly sessionId: SessionId
  readonly meta?: {
    readonly cwd?: string
    readonly parentSession?: SessionId
    readonly isSeeded?: boolean
    readonly agentPreset?: string
  }
  readonly setup?: AgentSetup
}

export interface ResumeAgentOptions {
  readonly resumeSessionId: SessionId
  readonly setup?: AgentSetup
}

export interface CreateAgentFromDataOptions {
  readonly mode: 'create' | 'restore'
  readonly setup?: AgentSetup
}

/**
 * Trusted execution metadata supplied by the runtime/caller (never parsed from
 * untrusted model tool arguments).
 */
export interface ToolExecutionOptions {
  readonly leaseGeneration?: number
  readonly signal?: AbortSignal
}

export interface ToolExecution {
  readonly callId: string
  readonly name: string
  readonly arguments: Readonly<Record<string, unknown>>
  readonly agent: Agent
  readonly leaseGeneration?: number
  readonly signal: AbortSignal
}

/**
 * Matches `packages/core/tools/src/contracts.ts@9e7a095` (`kind` discriminant):
 * `cancel` carries no `reason`; `ask` has optional `reason` / `displayReason`
 * (optional `info` on `deny` omitted in this minimal simulator).
 */
export type PreToolDecision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly reason: string }
  | { readonly kind: 'cancel' }
  | {
      readonly kind: 'ask'
      readonly reason?: string
      readonly displayReason?: { readonly en: string; readonly [locale: string]: string }
    }

export type PreExecuteListener = (
  exec: ToolExecution,
  next: () => Promise<PreToolDecision>,
) => Promise<PreToolDecision>

export interface ToolRestriction {
  readonly allow?: readonly string[]
  readonly deny?: readonly string[]
}

export interface AgentScopedContext {
  readonly tools: {
    restrict(filter: ToolRestriction): () => void
  }
  /** Cordis-style scoped event registration (`tools/pre-execute` waterfall). */
  on(event: 'tools/pre-execute', listener: PreExecuteListener): () => void
}

export type ApprovalOutcome =
  | 'allowed-once'
  | 'rejected'
  | 'cancelled'
  | 'unavailable'

/**
 * Mirrors `@deepseek-ai/dsh-user-approval` (`ctx.approval`):
 * `request()` enforces an open turn so approval audit pairs stay turn-enclosed.
 */
export class InTurnApprovalService {
  private readonly openTurns = new Set<SessionId>()
  private readonly answerer: (sessionId: SessionId, toolName: string) => ApprovalOutcome

  constructor(answerer: (sessionId: SessionId, toolName: string) => ApprovalOutcome) {
    this.answerer = answerer
  }

  enterTurn(sessionId: SessionId): void {
    this.openTurns.add(sessionId)
  }

  leaveTurn(sessionId: SessionId): void {
    this.openTurns.delete(sessionId)
  }

  async request(agent: Agent, toolName: string): Promise<ApprovalOutcome> {
    if (!this.openTurns.has(agent.id)) {
      throw new Error(
        'approval.request() outside an open turn: out-of-band Dashboard/teardown consent must use a separate receipt service.',
      )
    }
    return this.answerer(agent.id, toolName)
  }
}

export interface MiniAgentRecord {
  readonly agent: Agent
  readonly restrictions: ToolRestriction[]
  readonly preExecuteListeners: PreExecuteListener[]
  disposed: boolean
}

export type DispatchGate = (exec: ToolExecution) => PreToolDecision | null

/**
 * Minimal local simulator of `AgentRegistry` (`ctx.agents`) and `ToolsService`
 * (`ctx.tools`) faithful to DSH 9e7a095:
 * - `setup(agentCtx, agent)` composes restrictions/listeners BEFORE publication.
 * - `AgentHandle` exposes `{ agent, dispose() }` (no `.scope` property).
 * - `tools/pre-execute` runs scoped listeners as a waterfall (`kind` discriminant).
 * - Re-checks cancellation (`exec.signal.aborted`) and pre-dispatch gates right
 *   before invoking the tool handler to close the PEP-to-dispatch TOCTOU window.
 */
export class MiniDshRuntime {
  private readonly live = new Map<SessionId, MiniAgentRecord>()
  private readonly persistedSessions = new Set<SessionId>()
  private readonly globalPreExecute: PreExecuteListener[] = []
  private readonly dispatchGates: DispatchGate[] = []
  private readonly toolHandlers = new Map<
    string,
    (args: Readonly<Record<string, unknown>>, exec: ToolExecution) => Promise<unknown>
  >()
  private readonly beforeDisposeHooks: Array<(agent: Agent) => Promise<void> | void> = []
  private readonly beforeResumeGuards: Array<(sessionId: SessionId) => void> = []

  registerTool(
    name: string,
    handler: (args: Readonly<Record<string, unknown>>, exec: ToolExecution) => Promise<unknown>,
  ): void {
    this.toolHandlers.set(name, handler)
  }

  /** Cordis-style global `tools/pre-execute` waterfall registration. */
  on(event: 'tools/pre-execute', listener: PreExecuteListener): () => void {
    if (event !== 'tools/pre-execute') {
      throw new Error(`unsupported event "${String(event)}"`)
    }
    this.globalPreExecute.push(listener)
    return () => {
      const idx = this.globalPreExecute.indexOf(listener)
      if (idx >= 0) this.globalPreExecute.splice(idx, 1)
    }
  }

  /**
   * Synchronous gate re-checked immediately before tool body invocation (after
   * async `tools/pre-execute` listeners settle) to close PEP-to-dispatch TOCTOU.
   */
  registerDispatchGate(gate: DispatchGate): () => void {
    this.dispatchGates.push(gate)
    return () => {
      const idx = this.dispatchGates.indexOf(gate)
      if (idx >= 0) this.dispatchGates.splice(idx, 1)
    }
  }

  /** Illustrates minimal generic Seam 2: opt-in awaited pre-dispose hook. */
  onBeforeDispose(hook: (agent: Agent) => Promise<void> | void): () => void {
    this.beforeDisposeHooks.push(hook)
    return () => {
      const idx = this.beforeDisposeHooks.indexOf(hook)
      if (idx >= 0) this.beforeDisposeHooks.splice(idx, 1)
    }
  }

  /** Illustrates minimal generic Seam 1: pre-activation admission/tombstone guard. */
  registerResumeGuard(guard: (sessionId: SessionId) => void): () => void {
    this.beforeResumeGuards.push(guard)
    return () => {
      const idx = this.beforeResumeGuards.indexOf(guard)
      if (idx >= 0) this.beforeResumeGuards.splice(idx, 1)
    }
  }

  private assertAdmissionAllowed(sessionId: SessionId): void {
    for (const guard of this.beforeResumeGuards) {
      guard(sessionId)
    }
  }

  async create(options: CreateAgentOptions): Promise<AgentHandle> {
    this.assertAdmissionAllowed(options.sessionId)
    if (this.live.has(options.sessionId)) {
      throw new Error(`agent "${options.sessionId}" is already registered`)
    }
    return this.publishAgent(options.sessionId, options.setup)
  }

  async resume(options: ResumeAgentOptions): Promise<AgentHandle> {
    this.assertAdmissionAllowed(options.resumeSessionId)
    if (!this.persistedSessions.has(options.resumeSessionId)) {
      throw new Error(`session "${options.resumeSessionId}" does not exist`)
    }
    if (this.live.has(options.resumeSessionId)) {
      throw new Error(`agent "${options.resumeSessionId}" is already live`)
    }
    return this.publishAgent(options.resumeSessionId, options.setup)
  }

  async createFromData(
    sessionId: SessionId,
    options: CreateAgentFromDataOptions,
  ): Promise<AgentHandle> {
    this.assertAdmissionAllowed(sessionId)
    if (this.live.has(sessionId)) {
      throw new Error(`agent "${sessionId}" is already live`)
    }
    return this.publishAgent(sessionId, options.setup)
  }

  get(sessionId: SessionId): Agent | undefined {
    return this.live.get(sessionId)?.agent
  }

  list(): Agent[] {
    return [...this.live.values()].map(entry => entry.agent)
  }

  async executeTool(
    agent: Agent,
    name: string,
    args: Readonly<Record<string, unknown>>,
    options: ToolExecutionOptions = {},
  ): Promise<{ ok: true; value: unknown } | { ok: false; code: string; reason: string }> {
    const entry = this.live.get(agent.id)
    if (entry === undefined || entry.disposed) {
      return { ok: false, code: 'AGENT_NOT_LIVE', reason: `agent "${agent.id}" is not live` }
    }
    for (const filter of entry.restrictions) {
      if (filter.allow !== undefined && !filter.allow.includes(name)) {
        return { ok: false, code: 'TOOL_RESTRICTED', reason: `tool "${name}" is outside scope allowlist` }
      }
      if (filter.deny !== undefined && filter.deny.includes(name)) {
        return { ok: false, code: 'TOOL_RESTRICTED', reason: `tool "${name}" is denied in scope` }
      }
    }

    const signal = options.signal ?? new AbortController().signal
    if (signal.aborted) {
      return { ok: false, code: 'ABORTED_BEFORE_DISPATCH', reason: 'caller signal already aborted' }
    }

    const exec: ToolExecution = {
      callId: `call-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      name,
      arguments: Object.freeze({ ...args }),
      agent,
      ...(options.leaseGeneration !== undefined ? { leaseGeneration: options.leaseGeneration } : {}),
      signal,
    }

    const chain = [...this.globalPreExecute, ...entry.preExecuteListeners]
    let index = 0
    const next = async (): Promise<PreToolDecision> => {
      if (index >= chain.length) return { kind: 'allow' }
      const listener = chain[index++]!
      return listener(exec, next)
    }

    const decision = await next()
    if (decision.kind !== 'allow') {
      return this.decisionToFailure(decision)
    }

    // Re-check cancellation, liveness, and dispatch gates right before tool body (anti-TOCTOU).
    if (exec.signal.aborted) {
      return { ok: false, code: 'ABORTED_BEFORE_DISPATCH', reason: 'call aborted after pre-execute policy settled' }
    }
    if (entry.disposed || this.live.get(agent.id) !== entry) {
      return { ok: false, code: 'AGENT_NOT_LIVE', reason: `agent "${agent.id}" disposed before dispatch` }
    }
    for (const gate of this.dispatchGates) {
      const gateDecision = gate(exec)
      if (gateDecision !== null && gateDecision.kind !== 'allow') {
        return this.decisionToFailure(gateDecision)
      }
    }

    const handler = this.toolHandlers.get(name)
    if (handler === undefined) {
      return { ok: false, code: 'UNKNOWN_TOOL', reason: `unknown tool "${name}"` }
    }
    const value = await handler(exec.arguments, exec)
    return { ok: true, value }
  }

  private decisionToFailure(
    decision: Exclude<PreToolDecision, { readonly kind: 'allow' }>,
  ): { readonly ok: false; readonly code: string; readonly reason: string } {
    switch (decision.kind) {
      case 'deny':
        return { ok: false, code: 'DENY', reason: decision.reason }
      case 'cancel':
        return { ok: false, code: 'CANCEL', reason: 'tool execution cancelled' }
      case 'ask':
        // Mirrors DSH tools/events.ts: missing approval support turns `ask` into denial.
        return {
          ok: false,
          code: 'DENY',
          reason: decision.reason ?? 'tool requires approval (no approval handler configured)',
        }
    }
  }

  private async publishAgent(sessionId: SessionId, setup?: AgentSetup): Promise<AgentHandle> {
    const restrictions: ToolRestriction[] = []
    const preExecuteListeners: PreExecuteListener[] = []

    const agentCtx: AgentScopedContext = {
      tools: {
        restrict(filter: ToolRestriction): () => void {
          restrictions.push(filter)
          return () => {
            const idx = restrictions.indexOf(filter)
            if (idx >= 0) restrictions.splice(idx, 1)
          }
        },
      },
      on(event: 'tools/pre-execute', listener: PreExecuteListener): () => void {
        if (event !== 'tools/pre-execute') {
          throw new Error(`unsupported scoped event "${String(event)}"`)
        }
        preExecuteListeners.push(listener)
        return () => {
          const idx = preExecuteListeners.indexOf(listener)
          if (idx >= 0) preExecuteListeners.splice(idx, 1)
        }
      },
    }

    const agent: Agent = { id: sessionId, ctx: agentCtx }
    // Run setup BEFORE publishing the agent into `live` (matches DSH AgentSetup contract).
    const commitHandle = setup !== undefined ? await setup(agentCtx, agent) : undefined

    // Re-check admission guards synchronously after async setup settles and before commit/publish
    // so an in-flight resume()/restore cannot bypass a teardown or tombstone sealed mid-setup.
    this.assertAdmissionAllowed(sessionId)
    if (this.live.has(sessionId)) {
      throw new Error(`agent "${sessionId}" is already live`)
    }
    if (commitHandle !== undefined && commitHandle !== null) {
      commitHandle.commit()
    }
    this.assertAdmissionAllowed(sessionId)
    if (this.live.has(sessionId)) {
      throw new Error(`agent "${sessionId}" is already live`)
    }

    const record: MiniAgentRecord = {
      agent,
      restrictions,
      preExecuteListeners,
      disposed: false,
    }
    this.persistedSessions.add(sessionId)
    this.live.set(sessionId, record)

    let inflightDispose: Promise<void> | undefined
    return {
      agent,
      dispose: async (): Promise<void> => {
        if (record.disposed) return
        if (inflightDispose !== undefined) return inflightDispose

        let resolveDispose!: () => void
        let rejectDispose!: (err: unknown) => void
        const gate = new Promise<void>((resolve, reject) => {
          resolveDispose = resolve
          rejectDispose = reject
        })
        // Prevent unhandledRejection if no secondary caller awaits `gate`, while still
        // propagating rejection to every caller that does await it.
        gate.catch(() => {})
        // Register shared promise BEFORE executing any beforeDispose hook (prevents sync re-entrancy).
        inflightDispose = gate

        try {
          for (const hook of [...this.beforeDisposeHooks]) {
            await hook(agent)
          }
          record.disposed = true
          this.live.delete(sessionId)
          resolveDispose()
        } catch (err) {
          rejectDispose(err)
          throw err
        } finally {
          if (inflightDispose === gate) {
            inflightDispose = undefined
          }
        }
      },
    }
  }
}
