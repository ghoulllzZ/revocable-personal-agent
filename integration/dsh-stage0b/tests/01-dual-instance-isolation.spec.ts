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
import { RevocablePersonalPlugin } from '../src/revocable-personal-plugin.ts'

async function mountRealDshHost(): Promise<Context> {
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
  await ctx.plugin(RevocablePersonalPlugin)
  return ctx
}

function makeTool(name: string, calls: string[]): ToolDefinition {
  return {
    name,
    description: `Stage-0b integration test tool: ${name}`,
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

async function execToolText(ctx: Context, agent: Parameters<typeof ctx.tools.getAll>[0], name: string): Promise<string> {
  const result = await executeToolFixture(ctx, {
    signal: new AbortController().signal,
    callId: brandString<ToolCallId>(`call-${name}-${Math.random().toString(16).slice(2, 8)}`),
    name,
    arguments: {},
    ...agent === undefined ? {} : { agent },
  })
  const first = result.content[0]
  return first?.type === 'text' ? first.text : JSON.stringify(result.content)
}

describe('Stage-0b (real DeepSeek Harness 0.4.0-rc.1): Dual-Instance Pre-Publication Isolation', () => {
  it('binds tool allowlists BEFORE agent/created fires and isolates Housing A from Reimbursement B', async () => {
    const ctx = await mountRealDshHost()
    const invoked: string[] = []
    ctx.tools.register(makeTool('housing.search', invoked))
    ctx.tools.register(makeTool('expense.parse', invoked))
    ctx.tools.register(makeTool('admin.dangerous', invoked))

    // Observe exact visible tool sets AT the moment `agent/created` fires (zero pre-restriction race window).
    const seenAtPublish = new Map<string, string[]>()
    ctx.on('agent/created', ({ agent }) => {
      seenAtPublish.set(agent.id, ctx.tools.getAll(agent).map(t => t.name).sort())
    })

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

    // 1. Pre-publication AgentSetup guarantee on real AgentLoop:
    expect(seenAtPublish.get(housing.handle.agent.id)).toEqual(['housing.search'])
    expect(seenAtPublish.get(expense.handle.agent.id)).toEqual(['expense.parse'])

    // 2. Real ToolRuntime enforces strict bidirectional isolation:
    expect(await execToolText(ctx, housing.handle.agent, 'housing.search')).toBe('ok:housing.search')
    expect(await execToolText(ctx, expense.handle.agent, 'expense.parse')).toBe('ok:expense.parse')

    // Cross-instance and ungranted global tools are invisible & unexecutable (indistinguishable from nonexistent):
    expect(await execToolText(ctx, housing.handle.agent, 'expense.parse')).toBe('Error: unknown tool "expense.parse"')
    expect(await execToolText(ctx, housing.handle.agent, 'admin.dangerous')).toBe('Error: unknown tool "admin.dangerous"')
    expect(await execToolText(ctx, expense.handle.agent, 'housing.search')).toBe('Error: unknown tool "housing.search"')
    expect(invoked).toEqual(['housing.search', 'expense.parse'])

    // 3. Disposing Housing A via real AgentHandle.dispose() leaves Reimbursement B completely unaffected:
    await ctx.personalLifecycle.disposeInstance(housing.record.instanceId)
    expect(ctx.agents.get(housing.record.sessionId)).toBeUndefined()
    expect(ctx.agents.get(expense.record.sessionId)).toBe(expense.handle.agent)
    expect(housing.record.state).toBe('DISPOSED')
    expect(await execToolText(ctx, expense.handle.agent, 'expense.parse')).toBe('ok:expense.parse')
  })

  it('keeps scoped instance-local tools invisible to sibling instances and global callers', async () => {
    const ctx = await mountRealDshHost()
    const invoked: string[] = []
    ctx.tools.register(makeTool('shared.clock', invoked))

    const housing = await ctx.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: ['shared.clock'],
    })
    const expense = await ctx.personalLifecycle.deriveInstance({
      userId: 'alice',
      blueprintId: 'expense',
      allowedTools: ['shared.clock'],
    })

    // Register a tool directly on Housing A's scoped Cordis context.
    housing.handle.agent.ctx.tools.register(makeTool('housing.private_score', invoked))

    expect(await execToolText(ctx, housing.handle.agent, 'housing.private_score')).toBe('ok:housing.private_score')
    expect(await execToolText(ctx, expense.handle.agent, 'housing.private_score')).toBe('Error: unknown tool "housing.private_score"')
    expect(await execToolText(ctx, undefined, 'housing.private_score')).toBe('Error: unknown tool "housing.private_score"')
    expect(invoked).toEqual(['housing.private_score'])
  })
})
