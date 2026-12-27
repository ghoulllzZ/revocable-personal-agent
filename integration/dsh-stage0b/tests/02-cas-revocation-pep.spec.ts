import { describe, expect, it, onTestFinished } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { RevocablePersonalPlugin, type RevocablePersonalPluginConfig } from '../src/revocable-personal-plugin.ts'

async function mountRealDshHost(config: RevocablePersonalPluginConfig = {}): Promise<Context> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, {})
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(RevocablePersonalPlugin, config)
  return ctx
}

function makeTool(name: string, calls: string[]): ToolDefinition {
  return {
    name,
    description: `Stage-0b PEP test tool: ${name}`,
    parameters: { type: 'object', properties: {} },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    execute: async () => {
      calls.push(name)
      return `ok:${name}`
    },
  }
}

async function execTool(
  ctx: Context,
  agent: Parameters<typeof ctx.tools.getAll>[0],
  name: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ readonly isError: boolean; readonly text: string }> {
  const result = await executeToolFixture(ctx, {
    signal,
    callId: brandString<ToolCallId>(`call-${name}-${Math.random().toString(16).slice(2, 8)}`),
    name,
    arguments: {},
    ...agent === undefined ? {} : { agent },
  })
  const first = result.content[0]
  return {
    isError: result.isError === true,
    text: first?.type === 'text' ? first.text : JSON.stringify(result.content),
  }
}

describe('Stage-0b (real DeepSeek Harness 0.4.0-rc.1): CAS Revocation & Real tools/pre-execute PEP', () => {
  it('revokes a single tool via CAS generation+1 on real tools/pre-execute without affecting sibling tools or instances', async () => {
    const ctx = await mountRealDshHost()
    const invoked: string[] = []
    ctx.tools.register(makeTool('housing.search', invoked))
    ctx.tools.register(makeTool('housing.commute', invoked))
    ctx.tools.register(makeTool('expense.parse', invoked))

    const housing = await ctx.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: ['housing.search', 'housing.commute'],
    })
    const expense = await ctx.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'expense',
      allowedTools: ['expense.parse'],
    })

    expect((await execTool(ctx, housing.handle.agent, 'housing.commute')).isError).toBe(false)

    // Fine-grained revoke of `housing.commute` via CAS (gen 1 -> 2):
    const revoked = ctx.personalLifecycle.revokeTool({
      instanceId: housing.record.instanceId,
      toolName: 'housing.commute',
      expectedGeneration: 1,
      operationId: 'revoke-commute-1',
    })
    expect(revoked).toEqual({ status: 'bumped', generation: 2 })
    // Idempotent replay returns duplicate(2); stale expectedGeneration returns conflict:
    expect(
      ctx.personalLifecycle.revokeTool({
        instanceId: housing.record.instanceId,
        toolName: 'housing.commute',
        expectedGeneration: 1,
        operationId: 'revoke-commute-1',
      }),
    ).toEqual({ status: 'duplicate', generation: 2 })
    expect(
      ctx.personalLifecycle.bumpGeneration({
        instanceId: housing.record.instanceId,
        expectedGeneration: 1,
        operationId: 'stale-op',
      }).status,
    ).toBe('conflict')

    // Real DSH ToolRuntime now denies `housing.commute`, while `housing.search` and sibling `expense.parse` keep working:
    const denied = await execTool(ctx, housing.handle.agent, 'housing.commute')
    expect(denied.isError).toBe(true)
    expect(denied.text).toContain('revoked')

    expect((await execTool(ctx, housing.handle.agent, 'housing.search')).isError).toBe(false)
    expect((await execTool(ctx, expense.handle.agent, 'expense.parse')).isError).toBe(false)
    expect(invoked).toEqual(['housing.commute', 'housing.search', 'expense.parse'])
  })

  it('emergencyFreeze blocks all tools on target instance and cancels an in-flight call racing between pre-execute and dispatch (anti-TOCTOU)', async () => {
    const ctx = await mountRealDshHost()
    const invoked: string[] = []
    ctx.tools.register(makeTool('housing.search', invoked))
    ctx.tools.register(makeTool('expense.parse', invoked))

    const housing = await ctx.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: ['housing.search'],
    })
    const expense = await ctx.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'expense',
      allowedTools: ['expense.parse'],
    })

    // Pause inside an async global `tools/pre-execute` listener AFTER scoped PEP allowed it,
    // then fire emergencyFreeze() before the listener settles so dispatch faces a mid-flight race.
    let releaseGate!: () => void
    let markGateReached!: () => void
    const gateReached = new Promise<void>(r => { markGateReached = r })
    ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.agent?.id === housing.handle.agent.id) {
        const decision = await next()
        markGateReached()
        await new Promise<void>(r => { releaseGate = r })
        return decision
      }
      return next()
    })

    const signal = ctx.personalLifecycle.getGenerationSignal(housing.record.instanceId)
    const inflight = execTool(ctx, housing.handle.agent, 'housing.search', signal)
    await gateReached

    const freeze = ctx.personalLifecycle.emergencyFreeze(housing.record.instanceId, 'panic-stop-1')
    expect(freeze).toEqual({ status: 'bumped', generation: 2 })
    expect(housing.record.state).toBe('EMERGENCY_FROZEN')
    expect(signal.aborted).toBe(true)

    releaseGate()
    const outcome = await inflight
    // Tool body MUST NOT have executed!
    expect(outcome.isError).toBe(true)
    expect(invoked).toEqual([])

    // Any subsequent call on frozen Housing A is denied by real tools/pre-execute:
    const afterFreeze = await execTool(ctx, housing.handle.agent, 'housing.search')
    expect(afterFreeze.isError).toBe(true)
    expect(afterFreeze.text).toContain('EMERGENCY_FROZEN')

    // Sibling Reimbursement B stays completely operational:
    const sibling = await execTool(ctx, expense.handle.agent, 'expense.parse')
    expect(sibling.isError).toBe(false)
    expect(sibling.text).toBe('ok:expense.parse')
    expect(invoked).toEqual(['expense.parse'])
  })
})

it('evicts successful operations in FIFO order without refreshing duplicates or caching conflicts', async () => {
  const ctx = await mountRealDshHost({ maxAppliedOps: 2 })
  const lifecycle = ctx.personalLifecycle
  const { record } = await lifecycle.deriveInstance({ userId: 'alice', blueprintId: 'housing', allowedTools: [] })
  const bump = (operationId: string, expectedGeneration: number) =>
    lifecycle.bumpGeneration({ instanceId: record.instanceId, operationId, expectedGeneration })

  expect(bump('a', 1)).toEqual({ status: 'bumped', generation: 2 })
  expect(bump('b', 2)).toEqual({ status: 'bumped', generation: 3 })
  expect(bump('c', 1).status).toBe('conflict')
  expect(bump('a', 1)).toEqual({ status: 'duplicate', generation: 2 })
  expect(bump('c', 3)).toEqual({ status: 'bumped', generation: 4 })
  expect(bump('a', 1).status).toBe('conflict')
  expect(bump('b', 2)).toEqual({ status: 'duplicate', generation: 3 })
  expect(bump('c', 3)).toEqual({ status: 'duplicate', generation: 4 })
})
