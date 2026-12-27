/**
 * Out-of-tree DeepSeek Harness Cordis plugin (`dsh-community-personal-lifecycle`)
 * layered directly atop real `@deepseek-ai/dsh-agent`, `@deepseek-ai/dsh-agent-loop`,
 * `@deepseek-ai/dsh-tools`, and `@deepseek-ai/dsh-workspace` (0.4.0-rc.1).
 *
 * Lives 100% outside `packages/core/*` and mutates zero upstream files.
 */
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'

export type InstanceId = string

export type PersonalInstanceState = 'ACTIVE' | 'REVOKED' | 'DISPOSED' | 'DESTROYED'

export interface PersonalInstanceRecord {
  readonly instanceId: InstanceId
  readonly sessionId: SessionId
  readonly userId: string
  readonly blueprintId: string
  readonly allowedTools: readonly string[]
  generation: number
  state: PersonalInstanceState
}

export interface DerivePersonalInstanceOptions {
  readonly userId: string
  readonly blueprintId: string
  readonly allowedTools: readonly string[]
  readonly sessionId?: string
  readonly model?: { readonly provider: string; readonly model: string }
}

export interface DerivedPersonalInstance {
  readonly record: PersonalInstanceRecord
  readonly handle: AgentHandle
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    personalLifecycle: RevocablePersonalPlugin
  }
}

export class RevocablePersonalPlugin extends Service {
  static inject = ['agents', 'tools']

  private readonly instances = new Map<InstanceId, PersonalInstanceRecord>()
  private readonly sessionToInstance = new Map<SessionId, InstanceId>()
  private readonly handles = new Map<InstanceId, AgentHandle>()

  constructor(ctx: Context) {
    super(ctx, 'personalLifecycle')
  }

  getInstance(instanceId: InstanceId): PersonalInstanceRecord | undefined {
    return this.instances.get(instanceId)
  }

  getInstanceBySession(sessionId: SessionId): PersonalInstanceRecord | undefined {
    const id = this.sessionToInstance.get(sessionId)
    return id === undefined ? undefined : this.instances.get(id)
  }

  /**
   * Derives an isolated personal agent on real `ctx.agents.create()` using
   * DSH's pre-publication `setup(agentCtx, agent)` hook so tool allowlists bind
   * BEFORE `agent/created` fires.
   */
  async deriveInstance(options: DerivePersonalInstanceOptions): Promise<DerivedPersonalInstance> {
    const instanceId = `inst-${options.blueprintId}-${randomUUID().slice(0, 8)}`
    const sessionId = brandString<SessionId>(options.sessionId ?? `sess-${instanceId}`)

    const record: PersonalInstanceRecord = {
      instanceId,
      sessionId,
      userId: options.userId,
      blueprintId: options.blueprintId,
      allowedTools: [...options.allowedTools],
      generation: 1,
      state: 'ACTIVE',
    }

    const handle = await this.ctx.agents.create({
      sessionId,
      ...options.model === undefined ? {} : { agentOptions: options.model },
      setup: (agentCtx, _agent: Agent) => {
        // Bind per-instance allowlist on the real scoped agent context BEFORE publication.
        agentCtx.tools.restrict({ allow: record.allowedTools })
        return {
          commit: () => {
            this.instances.set(instanceId, record)
            this.sessionToInstance.set(sessionId, instanceId)
          },
        }
      },
    })

    this.handles.set(instanceId, handle)
    return { record, handle }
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
