import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  InTurnApprovalService,
  MiniDshRuntime,
} from '../src/dsh-contracts.ts'
import {
  OutOfBandConsentService,
  PersonalLifecycleController,
  PersonalVaultService,
  RevisionedTaskStateStore,
  digestPayload,
} from '../src/personal-runtime.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

function withTempStore(): {
  readonly ledgerPath: string
  readonly vaultPath: string
  readonly cleanup: () => void
} {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-personal-spike-'))
  return {
    ledgerPath: join(dir, 'ledger.json'),
    vaultPath: join(dir, 'vault.json'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

test('1. Pre-publication AgentSetup enforces dual-instance isolation, mandatory leaseGeneration & CAS revocation', async () => {
  const { ledgerPath, cleanup } = withTempStore()
  try {
    const runtime = new MiniDshRuntime()
    runtime.registerTool('housing.search', async () => ({ listings: 3 }))
    runtime.registerTool('expense.parse', async () => ({ receipts: 5 }))

    const vault = new PersonalVaultService()
    const consent = new OutOfBandConsentService()
    const taskStates = new RevisionedTaskStateStore()
    const controller = new PersonalLifecycleController({ runtime, vault, consent, taskStates, ledgerPath })

    const housing = await controller.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: ['housing.search'],
      allowedCategories: ['housing.basic_preferences'],
    })
    const expense = await controller.deriveInstance({
      userId: 'alice',
      blueprintId: 'expense',
      allowedTools: ['expense.parse'],
      allowedCategories: ['finance.reimbursement'],
    })

    // Cross-instance tool calls are rejected at the scope allowlist boundary.
    const crossCall = await runtime.executeTool(housing.handle.agent, 'expense.parse', {}, { leaseGeneration: 1 })
    assert.equal(crossCall.ok, false)
    assert.equal(crossCall.code, 'TOOL_RESTRICTED')

    // Omitting leaseGeneration MUST fail closed (never fall back to live generation).
    const missingGenCall = await runtime.executeTool(housing.handle.agent, 'housing.search', {})
    assert.equal(missingGenCall.ok, false)
    assert.equal(missingGenCall.code, 'DENY')

    const validHousing = await runtime.executeTool(housing.handle.agent, 'housing.search', {}, { leaseGeneration: 1 })
    assert.equal(validHousing.ok, true)

    // CAS generation bump invalidates delayed callback carrying gen=1 while leaving sibling untouched.
    const bumped = controller.bumpGeneration({
      instanceId: housing.record.instanceId,
      expectedGeneration: 1,
      operationId: 'revoke-op-1',
    })
    assert.deepEqual(bumped, { status: 'bumped', generation: 2 })

    // Duplicate operationId is idempotent; stale expectedGeneration reports conflict.
    assert.deepEqual(
      controller.bumpGeneration({ instanceId: housing.record.instanceId, expectedGeneration: 1, operationId: 'revoke-op-1' }),
      { status: 'duplicate', generation: 2 },
    )
    assert.equal(
      controller.bumpGeneration({ instanceId: housing.record.instanceId, expectedGeneration: 1, operationId: 'revoke-op-2' }).status,
      'conflict',
    )

    const staleCall = await runtime.executeTool(housing.handle.agent, 'housing.search', {}, { leaseGeneration: 1 })
    assert.equal(staleCall.ok, false)
    assert.equal(staleCall.code, 'DENY')

    // Sibling Expense instance remains 100% unaffected.
    const siblingCall = await runtime.executeTool(expense.handle.agent, 'expense.parse', {}, { leaseGeneration: 1 })
    assert.equal(siblingCall.ok, true)

    // Verify DSH 9e7a095 PreToolDecision shapes: `cancel` without reason and `ask` with optional reason.
    const unsubCancel = runtime.on('tools/pre-execute', async () => ({ kind: 'cancel' }))
    const cancelled = await runtime.executeTool(expense.handle.agent, 'expense.parse', {}, { leaseGeneration: 1 })
    assert.equal(cancelled.ok, false)
    assert.equal(cancelled.code, 'CANCEL')
    unsubCancel()

    const unsubAsk = runtime.on('tools/pre-execute', async () => ({ kind: 'ask' }))
    const asked = await runtime.executeTool(expense.handle.agent, 'expense.parse', {}, { leaseGeneration: 1 })
    assert.equal(asked.ok, false)
    assert.equal(asked.code, 'DENY')
    unsubAsk()
  } finally {
    cleanup()
  }
})

test('2. Revoking between tools/pre-execute pass and tool dispatch blocks execution (anti-TOCTOU)', async () => {
  const { ledgerPath, cleanup } = withTempStore()
  try {
    const runtime = new MiniDshRuntime()
    let toolBodyInvocations = 0
    runtime.registerTool('housing.search', async () => {
      toolBodyInvocations += 1
      return { listings: 1 }
    })

    const controller = new PersonalLifecycleController({
      runtime,
      vault: new PersonalVaultService(),
      consent: new OutOfBandConsentService(),
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
    })

    const housing = await controller.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: ['housing.search'],
      allowedCategories: [],
    })

    // Register an async pre-execute listener that allows AFTER revocation races in.
    let releaseListener!: () => void
    const listenerReached = new Promise<void>(resolve => {
      runtime.on('tools/pre-execute', async (_exec, next) => {
        const dec = await next()
        resolve()
        await new Promise<void>(r => { releaseListener = r })
        return dec
      })
    })

    const signal = controller.getGenerationSignal(housing.record.instanceId)
    const pendingCall = runtime.executeTool(
      housing.handle.agent,
      'housing.search',
      {},
      { leaseGeneration: 1, signal },
    )

    await listenerReached
    // Revoke generation AFTER PEP passed but BEFORE tool body runs.
    controller.bumpGeneration({
      instanceId: housing.record.instanceId,
      expectedGeneration: 1,
      operationId: 'mid-flight-revoke',
    })
    releaseListener()

    const outcome = await pendingCall
    assert.equal(outcome.ok, false)
    assert.equal(outcome.code, 'ABORTED_BEFORE_DISPATCH')
    assert.equal(toolBodyInvocations, 0)
  } finally {
    cleanup()
  }
})

test('3. Out-of-band Dashboard consent is separated from turn-bound ctx.approval.request()', async () => {
  const runtime = new MiniDshRuntime()
  const approval = new InTurnApprovalService(() => 'allowed-once')
  const handle = await runtime.create({ sessionId: 'sess-turn-test' })

  // Outside an open turn, DSH `ctx.approval.request()` rejects (verified in DSH 9e7a095).
  await assert.rejects(
    () => approval.request(handle.agent, 'vault.pushdown'),
    /outside an open turn/,
  )

  approval.enterTurn(handle.agent.id)
  assert.equal(await approval.request(handle.agent, 'vault.pushdown'), 'allowed-once')
  approval.leaveTurn(handle.agent.id)
})

test('4. Vault schema catalog prevents existence & mixed-sensitivity leaks, enforces atomic pushdown race & per-user budget', async () => {
  const vault = new PersonalVaultService({ maxGeoQueriesPerWindow: 2, aggregationWindowMs: 60_000 })
  vault.registerSchema({ category: 'work.location', slot: 'work.office_coordinates', defaultSensitivity: 'sensitive' })
  vault.registerSchema({ category: 'housing.basic_preferences', slot: 'housing.residence.preferences', defaultSensitivity: 'ordinary' })

  // Before seeding any sensitive record, ungranted caller sees schema without count.
  const catalogBefore = vault.listCatalog('alice', { allowedCategories: ['housing.basic_preferences'] })
  const sensitiveBefore = catalogBefore.find(e => e.slot === 'work.office_coordinates')
  assert.deepEqual(sensitiveBefore, {
    category: 'work.location',
    slot: 'work.office_coordinates',
    sensitivity: 'sensitive',
  })

  // After seeding a sensitive record, ungranted caller sees the EXACT same entry (zero existence side-channel).
  vault.seedRecord('alice', {
    slot: 'work.office_coordinates',
    category: 'work.location',
    recordType: 'user_fact',
    sensitivity: 'sensitive',
    value: { lat: 39.9042, lon: 116.4074 },
  })
  const catalogAfter = vault.listCatalog('alice', { allowedCategories: ['housing.basic_preferences'] })
  const sensitiveAfter = catalogAfter.find(e => e.slot === 'work.office_coordinates')
  assert.deepEqual(sensitiveAfter, sensitiveBefore)

  // Mixed-sensitivity non-interference: adding ordinary AND sensitive records into an ordinary
  // schema slot must produce deep-equal catalog entries for ungranted callers (zero sensitivity flip,
  // zero count appearance/disappearance).
  const ungrantedBeforeAll = vault.listCatalog('alice', { allowedCategories: ['finance.reimbursement'] })
  const ungrantedHousingBeforeAll = ungrantedBeforeAll.find(e => e.slot === 'housing.residence.preferences')
  assert.deepEqual(ungrantedHousingBeforeAll, {
    category: 'housing.basic_preferences',
    slot: 'housing.residence.preferences',
    sensitivity: 'ordinary',
  })

  vault.seedRecord('alice', {
    slot: 'housing.residence.preferences',
    category: 'housing.basic_preferences',
    recordType: 'user_fact',
    sensitivity: 'ordinary',
    value: { quiet_environment: true },
  })
  const ungrantedBeforeSensitive = vault.listCatalog('alice', { allowedCategories: ['finance.reimbursement'] })
  const authorizedBeforeSensitive = vault.listCatalog('alice', { allowedCategories: ['housing.basic_preferences'] })
  assert.deepEqual(
    ungrantedBeforeSensitive.find(e => e.slot === 'housing.residence.preferences'),
    ungrantedHousingBeforeAll,
  )
  assert.deepEqual(
    authorizedBeforeSensitive.find(e => e.slot === 'housing.residence.preferences'),
    {
      category: 'housing.basic_preferences',
      slot: 'housing.residence.preferences',
      sensitivity: 'ordinary',
      recordCount: 1,
    },
  )

  // Seed a sensitive record into the SAME slot (plus an unregistered sensitive record).
  vault.seedRecord('alice', {
    slot: 'housing.residence.preferences',
    category: 'housing.basic_preferences',
    recordType: 'user_fact',
    sensitivity: 'sensitive',
    value: { exact_home_block: 'Block 9' },
  })
  vault.seedRecord('alice', {
    slot: 'health.unregistered_secret',
    category: 'health.private',
    recordType: 'user_fact',
    sensitivity: 'sensitive',
    value: { note: 'redacted' },
  })

  // Both ungranted and category-authorized agents see byte-for-byte identical catalogs before vs after!
  assert.deepEqual(
    vault.listCatalog('alice', { allowedCategories: ['finance.reimbursement'] }),
    ungrantedBeforeSensitive,
  )
  assert.deepEqual(
    vault.listCatalog('alice', { allowedCategories: ['housing.basic_preferences'] }),
    authorizedBeforeSensitive,
  )

  // User's own Trust Dashboard (`includeSensitiveMetadata: true`) accurately sees escalated sensitivity & total count.
  const dashboardCatalog = vault.listCatalog('alice', { allowedCategories: [], includeSensitiveMetadata: true })
  assert.deepEqual(
    dashboardCatalog.find(e => e.slot === 'housing.residence.preferences'),
    {
      category: 'housing.basic_preferences',
      slot: 'housing.residence.preferences',
      sensitivity: 'sensitive',
      recordCount: 2,
    },
  )

  // Concurrent race on the same single-use sensitive grant: strictly 1 wins, 1 rejected.
  const input1 = { candidateLat: 39.915, candidateLon: 116.4074, maxKm: 5 }
  const grant1 = vault.issueSingleUseGrant({
    userId: 'alice',
    instanceId: 'inst-a',
    generation: 1,
    predicateId: 'geo.distance_bucket',
    requestDigest: digestPayload({ slot: 'work.office_coordinates', input: input1 }),
    ttlMs: 60_000,
  })
  const [raceA, raceB] = await Promise.all([
    vault.evaluatePushdown({
      userId: 'alice',
      instanceId: 'inst-a',
      generation: 1,
      liveGeneration: 1,
      predicateId: 'geo.distance_bucket',
      sensitiveSlot: 'work.office_coordinates',
      grantId: grant1.grantId,
      input: input1,
      nowMs: 1_000,
    }),
    vault.evaluatePushdown({
      userId: 'alice',
      instanceId: 'inst-a',
      generation: 1,
      liveGeneration: 1,
      predicateId: 'geo.distance_bucket',
      sensitiveSlot: 'work.office_coordinates',
      grantId: grant1.grantId,
      input: input1,
      nowMs: 1_000,
    }),
  ])
  const wins = [raceA, raceB].filter(r => r.ok)
  const denials = [raceA, raceB].filter(r => !r.ok)
  assert.equal(wins.length, 1)
  assert.equal(denials.length, 1)
  assert.equal(denials[0]!.code, 'GRANT_INVALID_OR_CONSUMED')
  assert.equal(wins[0]!.result.within_5km, true)
  assert.equal(wins[0]!.result.distance_bucket, '1-2km')

  // Second query consumes remaining per-user budget; third query from a DIFFERENT instance is blocked.
  const input2 = { candidateLat: 39.92, candidateLon: 116.41, maxKm: 5 }
  const grant2 = vault.issueSingleUseGrant({
    userId: 'alice',
    instanceId: 'inst-b',
    generation: 1,
    predicateId: 'geo.distance_bucket',
    requestDigest: digestPayload({ slot: 'work.office_coordinates', input: input2 }),
    ttlMs: 60_000,
  })
  assert.equal(
    (await vault.evaluatePushdown({
      userId: 'alice',
      instanceId: 'inst-b',
      generation: 1,
      liveGeneration: 1,
      predicateId: 'geo.distance_bucket',
      sensitiveSlot: 'work.office_coordinates',
      grantId: grant2.grantId,
      input: input2,
      nowMs: 2_000,
    })).ok,
    true,
  )

  const grant3 = vault.issueSingleUseGrant({
    userId: 'alice',
    instanceId: 'inst-c',
    generation: 1,
    predicateId: 'geo.distance_bucket',
    requestDigest: digestPayload({ slot: 'work.office_coordinates', input: input2 }),
    ttlMs: 60_000,
  })
  const third = await vault.evaluatePushdown({
    userId: 'alice',
    instanceId: 'inst-c',
    generation: 1,
    liveGeneration: 1,
    predicateId: 'geo.distance_bucket',
    sensitiveSlot: 'work.office_coordinates',
    grantId: grant3.grantId,
    input: input2,
    nowMs: 3_000,
  })
  assert.equal(third.ok, false)
  assert.equal(third.code, 'AGGREGATION_LIMIT_EXCEEDED')
})

test('5. Vault commitAtTeardown isolates idempotency keys across users and rejects payload mismatch', () => {
  const vault = new PersonalVaultService()
  const aliceWrites = [
    {
      bucket: 'user_fact' as const,
      record: {
        slot: 'housing.saved',
        category: 'housing.saved_listings',
        recordType: 'user_fact' as const,
        sensitivity: 'ordinary' as const,
        value: { id: 'alice-1' },
      },
    },
  ]
  const bobWrites = [
    {
      bucket: 'user_fact' as const,
      record: {
        slot: 'housing.saved',
        category: 'housing.saved_listings',
        recordType: 'user_fact' as const,
        sensitivity: 'ordinary' as const,
        value: { id: 'bob-1' },
      },
    },
  ]

  const rAlice1 = vault.commitAtTeardown('alice', 'plan-shared-id', aliceWrites)
  assert.equal(rAlice1.idempotentReplay, false)

  // Different user reusing the same drainPlanId commits cleanly without colliding.
  const rBob = vault.commitAtTeardown('bob', 'plan-shared-id', bobWrites)
  assert.equal(rBob.idempotentReplay, false)
  assert.equal(vault.getAllRecordsForAudit('alice').length, 1)
  assert.equal(vault.getAllRecordsForAudit('bob').length, 1)

  // Same user + same drainPlanId + identical payload replays idempotently.
  const rAlice2 = vault.commitAtTeardown('alice', 'plan-shared-id', aliceWrites)
  assert.equal(rAlice2.idempotentReplay, true)
  assert.equal(vault.getAllRecordsForAudit('alice').length, 1)

  // Same user + same drainPlanId + different payload rejects loudly.
  assert.throws(
    () => vault.commitAtTeardown('alice', 'plan-shared-id', bobWrites),
    /idempotency conflict/,
  )

  // Delimiter-collision regression: ("a::b", "c") vs ("a", "b::c") must NEVER collide.
  const rDelim1 = vault.commitAtTeardown('a::b', 'c', aliceWrites)
  const rDelim2 = vault.commitAtTeardown('a', 'b::c', bobWrites)
  assert.equal(rDelim1.idempotentReplay, false)
  assert.equal(rDelim2.idempotentReplay, false)
  assert.equal(vault.getAllRecordsForAudit('a::b').length, 1)
  assert.equal(vault.getAllRecordsForAudit('a').length, 1)
})

test('6. State machine cancel restores PAUSED/FAILED/EMERGENCY_FROZEN and DESTROYED is strictly irreversible', async () => {
  const { ledgerPath, cleanup } = withTempStore()
  try {
    const runtime = new MiniDshRuntime()
    const consent = new OutOfBandConsentService()
    const controller = new PersonalLifecycleController({
      runtime,
      vault: new PersonalVaultService(),
      consent,
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
    })

    const paused = await controller.deriveInstance({ userId: 'alice', blueprintId: 'p', allowedTools: [], allowedCategories: [] })
    controller.pauseInstance(paused.record.instanceId)
    controller.enterTeardownPreview(paused.record.instanceId)
    assert.equal(controller.cancelTeardownPreview(paused.record.instanceId), 'PAUSED')

    const failed = await controller.deriveInstance({ userId: 'alice', blueprintId: 'f', allowedTools: [], allowedCategories: [] })
    controller.markFailed(failed.record.instanceId)
    controller.enterTeardownPreview(failed.record.instanceId)
    assert.equal(controller.cancelTeardownPreview(failed.record.instanceId), 'FAILED')

    const frozen = await controller.deriveInstance({ userId: 'alice', blueprintId: 'e', allowedTools: [], allowedCategories: [] })
    controller.registerSchedule(frozen.record.instanceId, 'cron-daily-scan')
    controller.emergencyStop(frozen.record.instanceId, 'stop-1')
    assert.equal(frozen.record.state, 'EMERGENCY_FROZEN')
    assert.deepEqual(controller.getActiveSchedules(frozen.record.instanceId), [])
    controller.enterTeardownPreview(frozen.record.instanceId)
    assert.equal(controller.cancelTeardownPreview(frozen.record.instanceId), 'EMERGENCY_FROZEN')

    // Complete teardown to DESTROYED, then verify DESTROYED rejects every transition.
    const receipt = consent.issue(
      'alice',
      frozen.record.instanceId,
      'teardown',
      digestPayload({ drainPlanId: 'plan-frozen-1', writes: [] }),
    )
    controller.enterTeardownPreview(frozen.record.instanceId)
    const done = await controller.executeApprovedTeardown({
      instanceId: frozen.record.instanceId,
      drainPlanId: 'plan-frozen-1',
      receiptId: receipt.receiptId,
      approvedWrites: [],
    })
    assert.equal(done.phase, 'DESTROYED')

    assert.throws(() => controller.markFailed(frozen.record.instanceId), /terminal DESTROYED/)
    assert.throws(() => controller.pauseInstance(frozen.record.instanceId), /cannot pause/)
    assert.throws(() => controller.enterTeardownPreview(frozen.record.instanceId), /terminal DESTROYED/)
    assert.equal(controller.emergencyStop(frozen.record.instanceId, 'stop-after-destroy').status, 'destroyed')
    assert.equal(frozen.record.state, 'DESTROYED')
  } finally {
    cleanup()
  }
})

test('7. True cross-restart crash recovery reloads persisted Vault & Ledger without duplicating records and blocks resurrection', async () => {
  const { ledgerPath, vaultPath, cleanup } = withTempStore()
  try {
    const runtime1 = new MiniDshRuntime()
    const vault1 = new PersonalVaultService({ storagePath: vaultPath })
    const consent1 = new OutOfBandConsentService()
    const taskStates1 = new RevisionedTaskStateStore()
    const controller1 = new PersonalLifecycleController({
      runtime: runtime1,
      vault: vault1,
      consent: consent1,
      taskStates: taskStates1,
      ledgerPath,
    })

    const housing = await controller1.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: [],
      allowedCategories: ['housing.basic_preferences'],
    })
    controller1.registerSchedule(housing.record.instanceId, 'daily-listings')

    const approvedWrites = [
      {
        bucket: 'user_fact' as const,
        record: {
          slot: 'housing.saved_listings',
          category: 'housing.saved_listings',
          recordType: 'user_fact' as const,
          sensitivity: 'ordinary' as const,
          value: { ids: ['apt-1', 'apt-2'] },
        },
      },
    ]
    const drainPlanId = 'plan-housing-001'
    const receipt = consent1.issue(
      'alice',
      housing.record.instanceId,
      'teardown',
      digestPayload({ drainPlanId, writes: approvedWrites }),
    )

    controller1.enterTeardownPreview(housing.record.instanceId)
    const crashedPlan = await controller1.executeApprovedTeardown({
      instanceId: housing.record.instanceId,
      drainPlanId,
      receiptId: receipt.receiptId,
      approvedWrites,
      simulateCrashAfterCleaning: true,
    })
    assert.equal(crashedPlan.phase, 'CLEANUP_PENDING')
    assert.equal(vault1.getAllRecordsForAudit('alice').length, 1)

    // True process restart: brand-new Runtime, brand-new persisted Vault, brand-new Controller.
    const runtime2 = new MiniDshRuntime()
    const vault2 = new PersonalVaultService({ storagePath: vaultPath })
    const controller2 = new PersonalLifecycleController({
      runtime: runtime2,
      vault: vault2,
      consent: new OutOfBandConsentService(),
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
    })
    const sealed = await controller2.reconcilePending()
    assert.deepEqual(sealed, [housing.record.instanceId])
    assert.equal(controller2.isDestroyed(housing.record.instanceId), true)
    // Reloaded Vault recognized persisted idempotency receipt and wrote zero duplicates.
    assert.equal(vault2.getAllRecordsForAudit('alice').length, 1)

    // Anti-resurrection guard blocks both `resume()` and `createFromData(data, { mode: 'restore' })`.
    await assert.rejects(
      () => runtime2.resume({ resumeSessionId: housing.record.sessionId }),
      /anti-resurrection tombstone guard/,
    )
    await assert.rejects(
      () => runtime2.createFromData(housing.record.sessionId, { mode: 'restore' }),
      /anti-resurrection tombstone guard/,
    )
  } finally {
    cleanup()
  }
})

test('8. Failed dispose() stays CLEANUP_PENDING in-process and across restart until external cleanup confirms', async () => {
  const { ledgerPath, vaultPath, cleanup } = withTempStore()
  try {
    const runtime1 = new MiniDshRuntime()
    let failDispose = true
    runtime1.onBeforeDispose(() => {
      if (failDispose) {
        throw new Error('transient sandbox teardown error')
      }
    })

    const vault1 = new PersonalVaultService({ storagePath: vaultPath })
    const consent1 = new OutOfBandConsentService()
    const controller1 = new PersonalLifecycleController({
      runtime: runtime1,
      vault: vault1,
      consent: consent1,
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
    })

    const inst = await controller1.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: [],
      allowedCategories: [],
    })
    const drainPlanId = 'plan-dispose-fail'
    const receipt = consent1.issue(
      'alice',
      inst.record.instanceId,
      'teardown',
      digestPayload({ drainPlanId, writes: [] }),
    )

    controller1.enterTeardownPreview(inst.record.instanceId)
    const firstAttempt = await controller1.executeApprovedTeardown({
      instanceId: inst.record.instanceId,
      drainPlanId,
      receiptId: receipt.receiptId,
      approvedWrites: [],
    })
    assert.equal(firstAttempt.phase, 'CLEANUP_PENDING')
    assert.equal(firstAttempt.disposed, false)
    assert.equal(controller1.isDestroyed(inst.record.instanceId), false)
    assert.ok(runtime1.get(inst.record.sessionId) !== undefined)

    // While dispose still fails in-process, reconcilePending MUST NOT return the instance as sealed.
    const failedReconcile = await controller1.reconcilePending()
    assert.deepEqual(failedReconcile, [])
    assert.equal(controller1.isDestroyed(inst.record.instanceId), false)
    assert.equal(inst.record.state, 'CLEANUP_PENDING')

    // Process restarts while `disposed === false` (original in-memory handle is gone).
    // Without an external reconciler confirming resource cleanup, controller MUST fail closed!
    const controllerNoReconciler = new PersonalLifecycleController({
      runtime: new MiniDshRuntime(),
      vault: new PersonalVaultService({ storagePath: vaultPath }),
      consent: new OutOfBandConsentService(),
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
    })
    assert.deepEqual(await controllerNoReconciler.reconcilePending(), [])
    assert.equal(controllerNoReconciler.isDestroyed(inst.record.instanceId), false)
    assert.equal(controllerNoReconciler.getTeardownPlan(inst.record.instanceId)?.phase, 'CLEANUP_PENDING')
    assert.equal(controllerNoReconciler.getTeardownPlan(inst.record.instanceId)?.disposed, false)

    // With an external reconciler returning rejected OR malformed receipts (empty/whitespace/missing
    // receiptId, non-boolean cleaned, null), plan MUST stay CLEANUP_PENDING (runtime fail-closed).
    let reclaimAttempts = 0
    const malformedResponses: unknown[] = [
      { cleaned: false, reason: 'sandbox still terminating' },
      { cleaned: true, receiptId: '' },
      { cleaned: true, receiptId: '   ' },
      { cleaned: true },
      { cleaned: 'yes', receiptId: 'fake' },
      null,
    ]
    const reclaimedIds: string[] = []
    const controllerWithReconciler = new PersonalLifecycleController({
      runtime: new MiniDshRuntime(),
      vault: new PersonalVaultService({ storagePath: vaultPath }),
      consent: new OutOfBandConsentService(),
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
      externalReconciler: {
        async reclaim(resourceId) {
          const idx = reclaimAttempts
          reclaimAttempts += 1
          if (idx < malformedResponses.length) {
            return malformedResponses[idx] as { readonly cleaned: true; readonly receiptId: string }
          }
          reclaimedIds.push(resourceId)
          return { cleaned: true, receiptId: `ext-rcpt-${reclaimAttempts}` }
        },
      },
    })
    for (let i = 0; i < malformedResponses.length; i += 1) {
      assert.deepEqual(await controllerWithReconciler.reconcilePending(), [])
      assert.equal(controllerWithReconciler.isDestroyed(inst.record.instanceId), false)
      assert.equal(controllerWithReconciler.getTeardownPlan(inst.record.instanceId)?.phase, 'CLEANUP_PENDING')
    }
    assert.equal(reclaimAttempts, malformedResponses.length)

    // Once external cleanup returns a valid non-empty receiptId, reconciler seals DESTROYED.
    assert.deepEqual(await controllerWithReconciler.reconcilePending(), [inst.record.instanceId])
    assert.equal(reclaimAttempts, malformedResponses.length + 1)
    assert.deepEqual(reclaimedIds, [inst.record.externalResourceId])
    assert.equal(controllerWithReconciler.isDestroyed(inst.record.instanceId), true)
    assert.equal(controllerWithReconciler.getTeardownPlan(inst.record.instanceId)?.phase, 'DESTROYED')
    assert.equal(
      controllerWithReconciler.getTeardownPlan(inst.record.instanceId)?.externalCleanupReceiptId,
      `ext-rcpt-${malformedResponses.length + 1}`,
    )

    // Also verify in-process recovery path succeeds cleanly on an isolated store once transient dispose clears.
    const isolated = withTempStore()
    try {
      const rtInProc = new MiniDshRuntime()
      let inProcFail = true
      rtInProc.onBeforeDispose(() => {
        if (inProcFail) throw new Error('transient in-process dispose failure')
      })
      const inProcConsent = new OutOfBandConsentService()
      const ctrlInProc = new PersonalLifecycleController({
        runtime: rtInProc,
        vault: new PersonalVaultService({ storagePath: isolated.vaultPath }),
        consent: inProcConsent,
        taskStates: new RevisionedTaskStateStore(),
        ledgerPath: isolated.ledgerPath,
      })
      const inProcessInst = await ctrlInProc.deriveInstance({
        userId: 'alice',
        blueprintId: 'retry-ok',
        allowedTools: [],
        allowedCategories: [],
      })
      const rcpt2 = inProcConsent.issue(
        'alice',
        inProcessInst.record.instanceId,
        'teardown',
        digestPayload({ drainPlanId: 'plan-inproc-retry', writes: [] }),
      )
      ctrlInProc.enterTeardownPreview(inProcessInst.record.instanceId)
      const pending = await ctrlInProc.executeApprovedTeardown({
        instanceId: inProcessInst.record.instanceId,
        drainPlanId: 'plan-inproc-retry',
        receiptId: rcpt2.receiptId,
        approvedWrites: [],
      })
      assert.equal(pending.phase, 'CLEANUP_PENDING')
      inProcFail = false
      assert.deepEqual(await ctrlInProc.reconcilePending(), [inProcessInst.record.instanceId])
      assert.equal(inProcessInst.record.state, 'DESTROYED')
    } finally {
      isolated.cleanup()
    }
  } finally {
    cleanup()
  }
})

test('9. Concurrent reconcilePending() calls cannot double-dispose or regress DESTROYED to CLEANUP_PENDING', async () => {
  const { ledgerPath, vaultPath, cleanup } = withTempStore()
  try {
    const runtime = new MiniDshRuntime()
    let hookCalls = 0
    runtime.onBeforeDispose(async () => {
      hookCalls += 1
      if (hookCalls === 1) {
        // Initial teardown fails, dropping plan into CLEANUP_PENDING.
        throw new Error('initial dispose failure')
      }
      if (hookCalls === 2) {
        // First retry takes 30ms then succeeds.
        await new Promise(resolve => setTimeout(resolve, 30))
        return
      }
      // If a concurrent overlapping reconcile ever invoked dispose a 3rd time, it would fail late.
      await new Promise(resolve => setTimeout(resolve, 60))
      throw new Error('late overlapping failure must never execute or clobber DESTROYED')
    })

    const consent = new OutOfBandConsentService()
    const controller = new PersonalLifecycleController({
      runtime,
      vault: new PersonalVaultService({ storagePath: vaultPath }),
      consent,
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
    })

    const inst = await controller.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing',
      allowedTools: [],
      allowedCategories: [],
    })
    const receipt = consent.issue(
      'alice',
      inst.record.instanceId,
      'teardown',
      digestPayload({ drainPlanId: 'plan-concurrent', writes: [] }),
    )
    controller.enterTeardownPreview(inst.record.instanceId)
    const first = await controller.executeApprovedTeardown({
      instanceId: inst.record.instanceId,
      drainPlanId: 'plan-concurrent',
      receiptId: receipt.receiptId,
      approvedWrites: [],
    })
    assert.equal(first.phase, 'CLEANUP_PENDING')
    assert.equal(hookCalls, 1)

    // Launch two concurrent reconcilePending() passes simultaneously.
    const [sealedA, sealedB] = await Promise.all([
      controller.reconcilePending(),
      controller.reconcilePending(),
    ])
    const allSealed = [...sealedA, ...sealedB]
    assert.deepEqual(allSealed, [inst.record.instanceId])
    assert.equal(hookCalls, 2, 'single-flight lock must prevent overlapping handle.dispose() calls')
    assert.equal(controller.isDestroyed(inst.record.instanceId), true)
    assert.equal(inst.record.state, 'DESTROYED')
    assert.equal(controller.getTeardownPlan(inst.record.instanceId)?.phase, 'DESTROYED')

    // Synchronous abort-listener re-entrancy during bumpGeneration() + 25 concurrent reconcilePending()
    // calls must still invoke beforeDispose strictly ONCE (lock registered before bumpGeneration).
    const reentrantStore = withTempStore()
    try {
      const rt2 = new MiniDshRuntime()
      let reentrantHookCalls = 0
      rt2.onBeforeDispose(async () => {
        reentrantHookCalls += 1
        await new Promise(resolve => setTimeout(resolve, 25))
      })
      const consent2 = new OutOfBandConsentService()
      const ctrl2 = new PersonalLifecycleController({
        runtime: rt2,
        vault: new PersonalVaultService({ storagePath: reentrantStore.vaultPath }),
        consent: consent2,
        taskStates: new RevisionedTaskStateStore(),
        ledgerPath: reentrantStore.ledgerPath,
      })
      const inst2 = await ctrl2.deriveInstance({
        userId: 'alice',
        blueprintId: 'housing',
        allowedTools: [],
        allowedCategories: [],
      })
      const reentrantPromises: Array<Promise<string[]>> = []
      ctrl2.getGenerationSignal(inst2.record.instanceId).addEventListener('abort', () => {
        // Trigger synchronous re-entrant reconcilePending() + burst of 25 concurrent passes.
        for (let i = 0; i < 26; i += 1) {
          reentrantPromises.push(ctrl2.reconcilePending())
        }
      })
      const rcpt2 = consent2.issue(
        'alice',
        inst2.record.instanceId,
        'teardown',
        digestPayload({ drainPlanId: 'plan-reentrant', writes: [] }),
      )
      ctrl2.enterTeardownPreview(inst2.record.instanceId)
      const done2 = await ctrl2.executeApprovedTeardown({
        instanceId: inst2.record.instanceId,
        drainPlanId: 'plan-reentrant',
        receiptId: rcpt2.receiptId,
        approvedWrites: [],
      })
      await Promise.all(reentrantPromises)
      assert.equal(done2.phase, 'DESTROYED')
      assert.equal(reentrantHookCalls, 1, 'synchronous abort re-entrancy must not double-dispose')
      assert.equal(ctrl2.isDestroyed(inst2.record.instanceId), true)
    } finally {
      reentrantStore.cleanup()
    }

    // Synchronous re-entrancy inside handle.dispose() beforeDispose hook triggering teardown:
    // inflightDispose gate MUST be registered BEFORE hooks run so the hook runs once and
    // teardown cannot seal DESTROYED before the first dispose fails.
    const disposeReentrantStore = withTempStore()
    try {
      const rt3 = new MiniDshRuntime()
      let disposeHookCalls = 0
      let shouldFailDispose = true
      let reentrantTeardownPromise: Promise<unknown> | undefined
      const consent3 = new OutOfBandConsentService()
      const ctrl3 = new PersonalLifecycleController({
        runtime: rt3,
        vault: new PersonalVaultService({ storagePath: disposeReentrantStore.vaultPath }),
        consent: consent3,
        taskStates: new RevisionedTaskStateStore(),
        ledgerPath: disposeReentrantStore.ledgerPath,
      })
      const inst3 = await ctrl3.deriveInstance({
        userId: 'alice',
        blueprintId: 'housing',
        allowedTools: [],
        allowedCategories: [],
      })
      const rcpt3 = consent3.issue(
        'alice',
        inst3.record.instanceId,
        'teardown',
        digestPayload({ drainPlanId: 'plan-dispose-reentrant', writes: [] }),
      )
      ctrl3.enterTeardownPreview(inst3.record.instanceId)

      rt3.onBeforeDispose(async () => {
        disposeHookCalls += 1
        if (disposeHookCalls === 1) {
          // Synchronously kick off approved teardown BEFORE any await inside the first hook!
          reentrantTeardownPromise = ctrl3.executeApprovedTeardown({
            instanceId: inst3.record.instanceId,
            drainPlanId: 'plan-dispose-reentrant',
            receiptId: rcpt3.receiptId,
            approvedWrites: [],
          })
        }
        await new Promise(resolve => setTimeout(resolve, 20))
        if (shouldFailDispose) {
          throw new Error('first dispose failed after reentrant teardown started')
        }
      })

      await assert.rejects(() => inst3.handle.dispose(), /first dispose failed/)
      assert.ok(reentrantTeardownPromise !== undefined)
      await reentrantTeardownPromise
      assert.equal(disposeHookCalls, 1, 'beforeDispose must execute strictly once on sync re-entrancy')
      assert.equal(ctrl3.isDestroyed(inst3.record.instanceId), false)
      assert.equal(inst3.record.state, 'CLEANUP_PENDING')

      // Lock was cleared after failure, so retry now disposes cleanly and seals DESTROYED.
      shouldFailDispose = false
      assert.deepEqual(await ctrl3.reconcilePending(), [inst3.record.instanceId])
      assert.equal(disposeHookCalls, 2)
      assert.equal(ctrl3.isDestroyed(inst3.record.instanceId), true)
      assert.equal(inst3.record.state, 'DESTROYED')
    } finally {
      disposeReentrantStore.cleanup()
    }

    // Synchronous abort listener inside emergencyStop() starting permanent teardown must NOT
    // have its DRAINING/DESTROYED state overwritten back to EMERGENCY_FROZEN.
    const estopReentrantStore = withTempStore()
    try {
      const rt4 = new MiniDshRuntime()
      let releaseSlowDispose!: () => void
      rt4.onBeforeDispose(async () => {
        await new Promise<void>(resolve => { releaseSlowDispose = resolve })
      })
      const consent4 = new OutOfBandConsentService()
      const ctrl4 = new PersonalLifecycleController({
        runtime: rt4,
        vault: new PersonalVaultService({ storagePath: estopReentrantStore.vaultPath }),
        consent: consent4,
        taskStates: new RevisionedTaskStateStore(),
        ledgerPath: estopReentrantStore.ledgerPath,
      })
      const inst4 = await ctrl4.deriveInstance({
        userId: 'alice',
        blueprintId: 'housing',
        allowedTools: [],
        allowedCategories: [],
      })
      const rcpt4 = consent4.issue(
        'alice',
        inst4.record.instanceId,
        'teardown',
        digestPayload({ drainPlanId: 'plan-estop-reentrant', writes: [] }),
      )
      ctrl4.enterTeardownPreview(inst4.record.instanceId)

      let teardownFromAbort: Promise<unknown> | undefined
      ctrl4.getGenerationSignal(inst4.record.instanceId).addEventListener('abort', () => {
        teardownFromAbort = ctrl4.executeApprovedTeardown({
          instanceId: inst4.record.instanceId,
          drainPlanId: 'plan-estop-reentrant',
          receiptId: rcpt4.receiptId,
          approvedWrites: [],
        })
      })

      const stopRes = ctrl4.emergencyStop(inst4.record.instanceId, 'estop-reentrant')
      assert.equal(stopRes.status, 'conflict')
      assert.equal(inst4.record.state, 'DRAINING')
      assert.throws(() => ctrl4.enterTeardownPreview(inst4.record.instanceId), /cannot enter TEARDOWN_PREVIEW/)

      releaseSlowDispose()
      assert.ok(teardownFromAbort !== undefined)
      await teardownFromAbort
      assert.equal(ctrl4.isDestroyed(inst4.record.instanceId), true)
      assert.equal(inst4.record.state, 'DESTROYED')
    } finally {
      estopReentrantStore.cleanup()
    }

    // Nested CAS bumpGeneration() triggered synchronously inside abort listener:
    // outer op A MUST return its own committed generation (2), matching its idempotent replay,
    // while inner op B returns 3 and only live generation 3 passes tool execution.
    const nestedCasStore = withTempStore()
    try {
      const rt5 = new MiniDshRuntime()
      rt5.registerTool('housing.search', async () => ({ ok: true }))
      const ctrl5 = new PersonalLifecycleController({
        runtime: rt5,
        vault: new PersonalVaultService({ storagePath: nestedCasStore.vaultPath }),
        consent: new OutOfBandConsentService(),
        taskStates: new RevisionedTaskStateStore(),
        ledgerPath: nestedCasStore.ledgerPath,
      })
      const inst5 = await ctrl5.deriveInstance({
        userId: 'alice',
        blueprintId: 'housing',
        allowedTools: ['housing.search'],
        allowedCategories: [],
      })

      let innerRes: ReturnType<PersonalLifecycleController['bumpGeneration']> | undefined
      ctrl5.getGenerationSignal(inst5.record.instanceId).addEventListener('abort', () => {
        innerRes = ctrl5.bumpGeneration({
          instanceId: inst5.record.instanceId,
          expectedGeneration: 2,
          operationId: 'nested-op-b',
        })
      })

      const outerRes = ctrl5.bumpGeneration({
        instanceId: inst5.record.instanceId,
        expectedGeneration: 1,
        operationId: 'outer-op-a',
      })
      const replayOuter = ctrl5.bumpGeneration({
        instanceId: inst5.record.instanceId,
        expectedGeneration: 1,
        operationId: 'outer-op-a',
      })

      assert.deepEqual(outerRes, { status: 'bumped', generation: 2 })
      assert.deepEqual(innerRes, { status: 'bumped', generation: 3 })
      assert.deepEqual(replayOuter, { status: 'duplicate', generation: 2 })
      assert.equal(inst5.record.generation, 3)

      // Superseded generation 2 (outer op A) MUST be denied; live generation 3 (inner op B) succeeds.
      const callWithGen2 = await rt5.executeTool(inst5.handle.agent, 'housing.search', {}, { leaseGeneration: 2 })
      assert.equal(callWithGen2.ok, false)
      assert.equal(callWithGen2.code, 'DENY')
      const callWithGen3 = await rt5.executeTool(inst5.handle.agent, 'housing.search', {}, { leaseGeneration: 3 })
      assert.equal(callWithGen3.ok, true)
    } finally {
      nestedCasStore.cleanup()
    }
  } finally {
    cleanup()
  }
})

test('10. Async resume() and createFromData(restore) racing with teardown/tombstone cannot publish a zombie agent', async () => {
  const { ledgerPath, vaultPath, cleanup } = withTempStore()
  try {
    const runtime = new MiniDshRuntime()
    const consent = new OutOfBandConsentService()
    const controller = new PersonalLifecycleController({
      runtime,
      vault: new PersonalVaultService({ storagePath: vaultPath }),
      consent,
      taskStates: new RevisionedTaskStateStore(),
      ledgerPath,
    })

    // Case A: resume() paused inside async setup() while teardown completes to DESTROYED.
    const instA = await controller.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing-a',
      allowedTools: [],
      allowedCategories: [],
    })
    // Temporarily release in-memory handle so resume() passes entry liveness check, then pause in setup().
    await instA.handle.dispose()
    let releaseResumeSetup!: () => void
    let markResumeEntered!: () => void
    const waitResumeEntered = new Promise<void>(r => { markResumeEntered = r })
    const pendingResume = runtime.resume({
      resumeSessionId: instA.record.sessionId,
      setup: async () => {
        markResumeEntered()
        await new Promise<void>(r => { releaseResumeSetup = r })
      },
    })
    await waitResumeEntered

    const rcptA = consent.issue(
      'alice',
      instA.record.instanceId,
      'teardown',
      digestPayload({ drainPlanId: 'plan-race-resume', writes: [] }),
    )
    controller.enterTeardownPreview(instA.record.instanceId)
    const doneA = await controller.executeApprovedTeardown({
      instanceId: instA.record.instanceId,
      drainPlanId: 'plan-race-resume',
      receiptId: rcptA.receiptId,
      approvedWrites: [],
    })
    assert.equal(doneA.phase, 'DESTROYED')

    releaseResumeSetup()
    await assert.rejects(() => pendingResume, /anti-resurrection tombstone guard/)
    assert.equal(runtime.get(instA.record.sessionId), undefined)
    assert.equal(runtime.list().length, 0)

    // Case B: createFromData(data, { mode: 'restore' }) paused inside async setup() while teardown seals.
    const instB = await controller.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing-b',
      allowedTools: [],
      allowedCategories: [],
    })
    await instB.handle.dispose()
    let releaseRestoreSetup!: () => void
    let markRestoreEntered!: () => void
    const waitRestoreEntered = new Promise<void>(r => { markRestoreEntered = r })
    const pendingRestore = runtime.createFromData(instB.record.sessionId, {
      mode: 'restore',
      setup: async () => {
        markRestoreEntered()
        await new Promise<void>(r => { releaseRestoreSetup = r })
      },
    })
    await waitRestoreEntered

    const rcptB = consent.issue(
      'alice',
      instB.record.instanceId,
      'teardown',
      digestPayload({ drainPlanId: 'plan-race-restore', writes: [] }),
    )
    controller.enterTeardownPreview(instB.record.instanceId)
    const doneB = await controller.executeApprovedTeardown({
      instanceId: instB.record.instanceId,
      drainPlanId: 'plan-race-restore',
      receiptId: rcptB.receiptId,
      approvedWrites: [],
    })
    assert.equal(doneB.phase, 'DESTROYED')

    releaseRestoreSetup()
    await assert.rejects(() => pendingRestore, /anti-resurrection tombstone guard/)
    assert.equal(runtime.get(instB.record.sessionId), undefined)
    assert.equal(runtime.list().length, 0)

    // Case C: Admission is also blocked while permanent teardown is still in CLEANUP_PENDING (pre-seal).
    let blockDispose = true
    runtime.onBeforeDispose(() => {
      if (blockDispose) throw new Error('still draining')
    })
    const instC = await controller.deriveInstance({
      userId: 'alice',
      blueprintId: 'housing-c',
      allowedTools: [],
      allowedCategories: [],
    })
    const rcptC = consent.issue(
      'alice',
      instC.record.instanceId,
      'teardown',
      digestPayload({ drainPlanId: 'plan-race-pending', writes: [] }),
    )
    controller.enterTeardownPreview(instC.record.instanceId)
    const pendingPlanC = await controller.executeApprovedTeardown({
      instanceId: instC.record.instanceId,
      drainPlanId: 'plan-race-pending',
      receiptId: rcptC.receiptId,
      approvedWrites: [],
    })
    assert.equal(pendingPlanC.phase, 'CLEANUP_PENDING')
    await assert.rejects(
      () => runtime.resume({ resumeSessionId: instC.record.sessionId }),
      /anti-resurrection teardown guard/,
    )
    await assert.rejects(
      () => runtime.createFromData(instC.record.sessionId, { mode: 'restore' }),
      /anti-resurrection teardown guard/,
    )
    assert.throws(() => controller.markFailed(instC.record.instanceId), /permanent teardown/)
    assert.equal(controller.emergencyStop(instC.record.instanceId, 'stop-during-teardown').status, 'conflict')
    blockDispose = false
  } finally {
    cleanup()
  }
})

test('11. Revisioned TaskState enforces optimistic lock conflicts, duplicate idempotency, and revoked generation rejection', () => {
  const store = new RevisionedTaskStateStore()
  store.init('inst-1', { maxRent: 5000 })

  const c1 = store.commit(
    { instanceId: 'inst-1', generation: 1, commandId: 'cmd-1', expectedRevision: 0, actor: 'agent_turn', patch: { maxRent: 4500 } },
    { generation: 1, state: 'ACTIVE' },
  )
  assert.equal(c1.status, 'committed')
  assert.equal(c1.revision, 1)

  const dup = store.commit(
    { instanceId: 'inst-1', generation: 1, commandId: 'cmd-1', expectedRevision: 0, actor: 'agent_turn', patch: { maxRent: 4500 } },
    { generation: 1, state: 'ACTIVE' },
  )
  assert.equal(dup.status, 'duplicate')
  assert.equal(dup.revision, 1)

  const conflict = store.commit(
    { instanceId: 'inst-1', generation: 1, commandId: 'cmd-2', expectedRevision: 0, actor: 'user_panel', patch: { maxRent: 4200 } },
    { generation: 1, state: 'ACTIVE' },
  )
  assert.equal(conflict.status, 'version_conflict')
  assert.equal(conflict.currentRevision, 1)
  assert.equal(conflict.snapshot['maxRent'], 4500)

  const revoked = store.commit(
    { instanceId: 'inst-1', generation: 1, commandId: 'cmd-3', expectedRevision: 1, actor: 'user_panel', patch: { maxRent: 4000 } },
    { generation: 2, state: 'ACTIVE' },
  )
  assert.equal(revoked.status, 'revoked')
  assert.equal(revoked.liveGeneration, 2)
})

test('12. cordis.patch.example.yml follows DSH `- insert:` patch syntax with community namespace (no top-level `plugins:`)', () => {
  const raw = readFileSync(join(HERE, '..', 'cordis.patch.example.yml'), 'utf8')
  const nonCommentLines = raw
    .split(/\r?\n/)
    .map(l => l.trimEnd())
    .filter(l => l.trim().length > 0 && !l.trim().startsWith('#'))
  assert.equal(nonCommentLines[0], '- insert:', 'DSH cordis.patch.yml must start with `- insert:` patch operations')
  assert.equal(
    nonCommentLines.some(l => /^plugins\s*:/.test(l)),
    false,
    'must not use legacy/invalid top-level `plugins:` format',
  )
  assert.equal(
    nonCommentLines.some(l => l.includes("'@deepseek-ai/dsh-personal-")),
    false,
    'proposed unbuilt packages must not squat the official `@deepseek-ai/` npm scope',
  )
  const ids = nonCommentLines.filter(l => l.trim().startsWith('- id:')).map(l => l.trim())
  assert.ok(ids.length >= 15, `expected plugin entries in patch example, found ${ids.length}`)
})
