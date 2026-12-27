/**
 * Stage-0a out-of-tree personal runtime plugins layered atop `MiniDshRuntime`
 * (local contract simulator modeling verified DeepSeek Harness 9e7a095 seams).
 *
 * Demonstrates and enforces:
 * 1. Pre-publication `AgentSetup` scoping, dual-instance isolation, mandatory
 *    trusted `leaseGeneration`, and anti-TOCTOU pre-dispatch re-verification
 * 2. Atomic CAS `generation` revocation (`expectedGeneration` + `operationId`),
 *    in-flight AbortController cancellation, persisted `sessionId -> instanceId`
 *    mapping, irreversible `DESTROYED` state, and anti-resurrection tombstone
 * 3. Out-of-band Dashboard consent receipts (separate from turn-bound `ctx.approval`)
 * 4. Schema-backed Vault catalog (zero existence/mixed-sensitivity leakage),
 *    closed pushdown predicate registry (`geo.distance_bucket`), atomic single-use
 *    sensitive grant consumption, per-user anti-aggregation budget, and
 *    disk-persisted cross-user-isolated idempotent `commitAtTeardown(userId, drainPlanId)`
 * 5. Persisted crash-recoverable Finalizer re-running failed `dispose()` and only
 *    returning sealed IDs once verified `DESTROYED`
 * 6. Revisioned `TaskState` with `committed | version_conflict | duplicate | revoked`
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type {
  AgentHandle,
  MiniDshRuntime,
  PreToolDecision,
  SessionId,
} from './dsh-contracts.ts'

export type InstanceId = string

export type LifecycleState =
  | 'ACTIVE'
  | 'PAUSED'
  | 'FAILED'
  | 'EMERGENCY_FROZEN'
  | 'TEARDOWN_PREVIEW'
  | 'TEARDOWN_APPROVED'
  | 'REVOKING'
  | 'DRAINING'
  | 'CLEANING'
  | 'VERIFYING'
  | 'CLEANUP_PENDING'
  | 'DESTROYED'

export type RecoverablePreTeardownState = 'ACTIVE' | 'PAUSED' | 'FAILED' | 'EMERGENCY_FROZEN'

export interface InstanceRecord {
  readonly instanceId: InstanceId
  readonly sessionId: SessionId
  readonly userId: string
  readonly blueprintId: string
  readonly externalResourceId: string
  generation: number
  state: LifecycleState
  previousState?: RecoverablePreTeardownState
  readonly allowedTools: readonly string[]
  readonly allowedCategories: readonly string[]
}

export type CasBumpResult =
  | { readonly status: 'bumped'; readonly generation: number }
  | { readonly status: 'duplicate'; readonly generation: number }
  | { readonly status: 'conflict'; readonly currentGeneration: number; readonly currentState: LifecycleState }
  | { readonly status: 'destroyed'; readonly generation: number }

export interface ConsentReceipt {
  readonly receiptId: string
  readonly userId: string
  readonly instanceId: InstanceId
  readonly action: 'teardown' | 'emergency_stop' | 'sensitive_pushdown'
  readonly planDigest: string
  readonly issuedAtMs: number
}

/**
 * Out-of-band consent receipt service for Trust Dashboard & teardown actions,
 * intentionally separate from DSH's turn-bound `ctx.approval.request()`.
 */
export class OutOfBandConsentService {
  private readonly receipts = new Map<string, ConsentReceipt>()

  issue(
    userId: string,
    instanceId: InstanceId,
    action: ConsentReceipt['action'],
    planDigest: string,
  ): ConsentReceipt {
    const receipt: ConsentReceipt = {
      receiptId: `rcpt-${randomUUID()}`,
      userId,
      instanceId,
      action,
      planDigest,
      issuedAtMs: Date.now(),
    }
    this.receipts.set(receipt.receiptId, receipt)
    return receipt
  }

  verify(
    receiptId: string,
    expected: {
      readonly userId: string
      readonly instanceId: InstanceId
      readonly action: ConsentReceipt['action']
      readonly planDigest: string
    },
  ): boolean {
    const found = this.receipts.get(receiptId)
    if (found === undefined) return false
    return (
      found.userId === expected.userId
      && found.instanceId === expected.instanceId
      && found.action === expected.action
      && found.planDigest === expected.planDigest
    )
  }
}

// ---------------------------------------------------------------------------
// Sovereign Personal Data Plane (Store -> ABAC -> Vault -> Pushdown)
// ---------------------------------------------------------------------------

export type RecordSensitivity = 'public' | 'ordinary' | 'restricted' | 'sensitive'
export type RecordType = 'user_fact' | 'ai_inference' | 'temporary'

const SENSITIVITY_RANK: Readonly<Record<RecordSensitivity, number>> = {
  public: 0,
  ordinary: 1,
  restricted: 2,
  sensitive: 3,
}

export interface VaultSchemaDefinition {
  readonly category: string
  readonly slot: string
  readonly defaultSensitivity: RecordSensitivity
}

export interface PersonalRecord {
  readonly slot: string
  readonly category: string
  readonly recordType: RecordType
  readonly sensitivity: RecordSensitivity
  readonly value: Readonly<Record<string, unknown>>
}

export interface VaultCatalogEntry {
  readonly category: string
  readonly slot: string
  readonly sensitivity: RecordSensitivity
  /** Omitted for ungranted categories and sensitive schemas to prevent existence/cardinality leaks. */
  readonly recordCount?: number
}

export interface VaultCatalogCaller {
  readonly allowedCategories: readonly string[]
  /**
   * True ONLY for trusted user-facing Trust Dashboard / Audit surfaces.
   * Standard / ungranted callers leave this unset or false so sensitive
   * records never perturb visible catalog sensitivity or counts.
   */
  readonly includeSensitiveMetadata?: boolean
}

export interface SingleUseSensitiveGrant {
  readonly grantId: string
  readonly userId: string
  readonly instanceId: InstanceId
  readonly generation: number
  readonly predicateId: keyof PushdownPredicateMap
  readonly requestDigest: string
  readonly recipient: 'local_only'
  readonly expiresAtMs: number
  consumed: boolean
}

export interface PushdownPredicateMap {
  'geo.distance_bucket': {
    readonly input: { readonly candidateLat: number; readonly candidateLon: number; readonly maxKm: number }
    readonly output: { readonly within_5km: boolean; readonly distance_bucket: '0-1km' | '1-2km' | '2-5km' | '>5km' }
  }
}

export interface AdjudicatedBucketWrite {
  readonly bucket: 'user_fact' | 'ai_inference_promoted'
  readonly record: PersonalRecord
}

export interface VaultCommitReceipt {
  readonly userId: string
  readonly drainPlanId: string
  readonly payloadDigest: string
  readonly committedSlots: readonly string[]
  readonly committedAtMs: number
  readonly idempotentReplay: boolean
}

interface PersistedVaultData {
  recordsByUser: Record<string, PersonalRecord[]>
  committedPlans: Record<string, VaultCommitReceipt>
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number): number => (deg * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function digestPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export class PersonalVaultService {
  private readonly schemas = new Map<string, VaultSchemaDefinition>()
  private readonly recordsByUser = new Map<string, PersonalRecord[]>()
  private readonly grants = new Map<string, SingleUseSensitiveGrant>()
  private readonly queryTimestampsByUser = new Map<string, number[]>()
  private readonly committedPlans = new Map<string, VaultCommitReceipt>()
  private readonly maxGeoQueriesPerWindow: number
  private readonly aggregationWindowMs: number
  private readonly storagePath: string | undefined

  constructor(options?: {
    readonly maxGeoQueriesPerWindow?: number
    readonly aggregationWindowMs?: number
    readonly storagePath?: string
  }) {
    this.maxGeoQueriesPerWindow = options?.maxGeoQueriesPerWindow ?? 5
    this.aggregationWindowMs = options?.aggregationWindowMs ?? 300_000
    this.storagePath = options?.storagePath
    if (this.storagePath !== undefined && existsSync(this.storagePath)) {
      const persisted = JSON.parse(readFileSync(this.storagePath, 'utf8')) as PersistedVaultData
      for (const [uid, recs] of Object.entries(persisted.recordsByUser)) {
        this.recordsByUser.set(uid, [...recs])
      }
      for (const [key, receipt] of Object.entries(persisted.committedPlans)) {
        this.committedPlans.set(key, receipt)
      }
    }
  }

  private persist(): void {
    if (this.storagePath === undefined) return
    const payload: PersistedVaultData = {
      recordsByUser: Object.fromEntries(this.recordsByUser.entries()),
      committedPlans: Object.fromEntries(this.committedPlans.entries()),
    }
    mkdirSync(dirname(this.storagePath), { recursive: true })
    writeFileSync(this.storagePath, JSON.stringify(payload, null, 2), 'utf8')
  }

  /** Register static Vault slot schemas so ungranted callers cannot infer record existence. */
  registerSchema(schema: VaultSchemaDefinition): void {
    this.schemas.set(JSON.stringify([schema.category, schema.slot]), schema)
  }

  seedRecord(userId: string, record: PersonalRecord): void {
    const list = this.recordsByUser.get(userId) ?? []
    list.push(record)
    this.recordsByUser.set(userId, list)
    this.persist()
  }

  getAllRecordsForAudit(userId: string): readonly PersonalRecord[] {
    return this.recordsByUser.get(userId) ?? []
  }

  /**
   * Non-interfering schema-driven menu-only discovery:
   * - For ungranted categories, output depends strictly on registered static schemas
   *   (zero sensitivity flip, zero count field, zero unregistered entries -> 0-bit leak).
   * - For category-authorized agents (`includeSensitiveMetadata !== true`), sensitive
   *   records NEVER alter sensitivity or `recordCount` of a slot (mixed-sensitivity safe).
   * - Trusted user-facing Dashboard/Audit (`includeSensitiveMetadata === true`) sees
   *   full max-sensitivity escalation and total counts across all records.
   */
  listCatalog(
    userId: string,
    caller: VaultCatalogCaller,
  ): VaultCatalogEntry[] {
    const records = this.recordsByUser.get(userId) ?? []

    if (caller.includeSensitiveMetadata === true) {
      const auditGrouped = new Map<
        string,
        { category: string; slot: string; sensitivity: RecordSensitivity; count: number }
      >()
      for (const [key, schema] of this.schemas.entries()) {
        auditGrouped.set(key, {
          category: schema.category,
          slot: schema.slot,
          sensitivity: schema.defaultSensitivity,
          count: 0,
        })
      }
      for (const rec of records) {
        const key = JSON.stringify([rec.category, rec.slot])
        const existing = auditGrouped.get(key)
        if (existing === undefined) {
          auditGrouped.set(key, {
            category: rec.category,
            slot: rec.slot,
            sensitivity: rec.sensitivity,
            count: 1,
          })
        } else {
          existing.count += 1
          if (SENSITIVITY_RANK[rec.sensitivity] > SENSITIVITY_RANK[existing.sensitivity]) {
            existing.sensitivity = rec.sensitivity
          }
        }
      }
      return [...auditGrouped.values()].map(item => ({
        category: item.category,
        slot: item.slot,
        sensitivity: item.sensitivity,
        recordCount: item.count,
      }))
    }

    // Aggregate ONLY non-sensitive records in categories authorized for this caller.
    const authorizedNonSensitive = new Map<
      string,
      { category: string; slot: string; sensitivity: RecordSensitivity; count: number }
    >()
    for (const rec of records) {
      if (rec.sensitivity === 'sensitive') continue
      if (!caller.allowedCategories.includes(rec.category)) continue
      const key = JSON.stringify([rec.category, rec.slot])
      const existing = authorizedNonSensitive.get(key)
      if (existing === undefined) {
        authorizedNonSensitive.set(key, {
          category: rec.category,
          slot: rec.slot,
          sensitivity: rec.sensitivity,
          count: 1,
        })
      } else {
        existing.count += 1
        if (SENSITIVITY_RANK[rec.sensitivity] > SENSITIVITY_RANK[existing.sensitivity]) {
          existing.sensitivity = rec.sensitivity
        }
      }
    }

    const entries: VaultCatalogEntry[] = []
    const emittedKeys = new Set<string>()

    for (const [key, schema] of this.schemas.entries()) {
      emittedKeys.add(key)
      const authorized = caller.allowedCategories.includes(schema.category)
      if (!authorized || schema.defaultSensitivity === 'sensitive') {
        // Purely static schema view: runtime records never perturb sensitivity or add/remove counts.
        entries.push({
          category: schema.category,
          slot: schema.slot,
          sensitivity: schema.defaultSensitivity,
        })
        continue
      }
      const agg = authorizedNonSensitive.get(key)
      const sensitivity =
        agg !== undefined && SENSITIVITY_RANK[agg.sensitivity] > SENSITIVITY_RANK[schema.defaultSensitivity]
          ? agg.sensitivity
          : schema.defaultSensitivity
      entries.push({
        category: schema.category,
        slot: schema.slot,
        sensitivity,
        recordCount: agg?.count ?? 0,
      })
    }

    for (const [key, agg] of authorizedNonSensitive.entries()) {
      if (emittedKeys.has(key)) continue
      entries.push({
        category: agg.category,
        slot: agg.slot,
        sensitivity: agg.sensitivity,
        recordCount: agg.count,
      })
    }

    return entries
  }

  issueSingleUseGrant(params: {
    readonly userId: string
    readonly instanceId: InstanceId
    readonly generation: number
    readonly predicateId: keyof PushdownPredicateMap
    readonly requestDigest: string
    readonly ttlMs: number
  }): SingleUseSensitiveGrant {
    const grant: SingleUseSensitiveGrant = {
      grantId: `grant-${randomUUID()}`,
      userId: params.userId,
      instanceId: params.instanceId,
      generation: params.generation,
      predicateId: params.predicateId,
      requestDigest: params.requestDigest,
      recipient: 'local_only',
      expiresAtMs: Date.now() + params.ttlMs,
      consumed: false,
    }
    this.grants.set(grant.grantId, grant)
    return grant
  }

  /**
   * Closed pushdown predicate evaluator with synchronous atomic single-use
   * consumption (no await before flipping `consumed = true`) and per-user
   * sliding-window anti-aggregation budget.
   */
  async evaluatePushdown<K extends keyof PushdownPredicateMap>(
    params: {
      readonly userId: string
      readonly instanceId: InstanceId
      readonly generation: number
      readonly liveGeneration: number
      readonly predicateId: K
      readonly sensitiveSlot: string
      readonly grantId: string
      readonly input: PushdownPredicateMap[K]['input']
      readonly nowMs?: number
    },
  ): Promise<
    | { readonly ok: true; readonly result: PushdownPredicateMap[K]['output'] }
    | { readonly ok: false; readonly code: string; readonly reason: string }
  > {
    const now = params.nowMs ?? Date.now()
    if (params.generation !== params.liveGeneration) {
      return { ok: false, code: 'STALE_GENERATION', reason: 'instance generation was revoked' }
    }

    // Per-user cumulative sliding-window anti-aggregation check (across all instances)
    const history = (this.queryTimestampsByUser.get(params.userId) ?? []).filter(
      ts => now - ts < this.aggregationWindowMs,
    )
    if (history.length >= this.maxGeoQueriesPerWindow) {
      this.queryTimestampsByUser.set(params.userId, history)
      return {
        ok: false,
        code: 'AGGREGATION_LIMIT_EXCEEDED',
        reason: `per-user sensitive geo query budget (${this.maxGeoQueriesPerWindow}) exceeded`,
      }
    }

    // Atomic synchronous check-and-consume before any await (prevents concurrent replay)
    const grant = this.grants.get(params.grantId)
    const reqDigest = digestPayload({ slot: params.sensitiveSlot, input: params.input })
    if (
      grant === undefined
      || grant.consumed
      || grant.userId !== params.userId
      || grant.instanceId !== params.instanceId
      || grant.generation !== params.generation
      || grant.predicateId !== params.predicateId
      || grant.requestDigest !== reqDigest
      || now > grant.expiresAtMs
    ) {
      return {
        ok: false,
        code: 'GRANT_INVALID_OR_CONSUMED',
        reason: 'single-use sensitive grant invalid, expired, or already consumed',
      }
    }
    grant.consumed = true
    history.push(now)
    this.queryTimestampsByUser.set(params.userId, history)

    const userRecords = this.recordsByUser.get(params.userId) ?? []
    const secret = userRecords.find(r => r.slot === params.sensitiveSlot)
    if (secret === undefined) {
      return { ok: false, code: 'SENSITIVE_RECORD_NOT_FOUND', reason: `slot "${params.sensitiveSlot}" missing` }
    }

    await Promise.resolve()

    const workLat = Number(secret.value['lat'])
    const workLon = Number(secret.value['lon'])
    const distKm = haversineKm(workLat, workLon, params.input.candidateLat, params.input.candidateLon)
    const bucket: PushdownPredicateMap['geo.distance_bucket']['output']['distance_bucket'] =
      distKm <= 1 ? '0-1km' : distKm <= 2 ? '1-2km' : distKm <= 5 ? '2-5km' : '>5km'

    return {
      ok: true,
      result: {
        within_5km: distKm <= params.input.maxKm,
        distance_bucket: bucket,
      },
    }
  }

  /**
   * Idempotent teardown commit keyed by `(userId, drainPlanId)` plus payload digest:
   * - Same user + same drainPlanId + identical payload -> idempotent replay (zero duplicate writes).
   * - Same user + same drainPlanId + different payload -> throws idempotency conflict.
   * - Different users with the same drainPlanId never collide.
   */
  commitAtTeardown(
    userId: string,
    drainPlanId: string,
    writes: readonly AdjudicatedBucketWrite[],
  ): VaultCommitReceipt {
    // Injective tuple key prevents delimiter collisions (e.g. ("a::b", "c") vs ("a", "b::c")).
    const idempotencyKey = JSON.stringify([userId, drainPlanId])
    const payloadDigest = digestPayload(writes)
    const existing = this.committedPlans.get(idempotencyKey)
    if (existing !== undefined) {
      if (existing.payloadDigest !== payloadDigest) {
        throw new Error(
          `idempotency conflict: drainPlanId "${drainPlanId}" for user "${userId}" reused with different payload`,
        )
      }
      return { ...existing, idempotentReplay: true }
    }

    const list = this.recordsByUser.get(userId) ?? []
    const slots: string[] = []
    for (const item of writes) {
      const normalized: PersonalRecord = {
        ...item.record,
        recordType: 'user_fact',
      }
      list.push(normalized)
      slots.push(normalized.slot)
    }
    this.recordsByUser.set(userId, list)
    const receipt: VaultCommitReceipt = {
      userId,
      drainPlanId,
      payloadDigest,
      committedSlots: slots,
      committedAtMs: Date.now(),
      idempotentReplay: false,
    }
    this.committedPlans.set(idempotencyKey, receipt)
    this.persist()
    return receipt
  }
}

// ---------------------------------------------------------------------------
// Revisioned Authoritative TaskState (with Conflict / Duplicate / Revoked)
// ---------------------------------------------------------------------------

export interface StateCommand {
  readonly instanceId: InstanceId
  readonly generation: number
  readonly commandId: string
  readonly expectedRevision: number
  readonly actor: 'user_panel' | 'agent_turn' | 'lifecycle_controller'
  readonly patch: Readonly<Record<string, unknown>>
}

export type StateCommitResult =
  | { readonly status: 'committed'; readonly revision: number; readonly state: Readonly<Record<string, unknown>> }
  | { readonly status: 'duplicate'; readonly revision: number; readonly state: Readonly<Record<string, unknown>> }
  | { readonly status: 'version_conflict'; readonly currentRevision: number; readonly snapshot: Readonly<Record<string, unknown>> }
  | { readonly status: 'revoked'; readonly liveGeneration: number; readonly lifecycleState: LifecycleState }

export class RevisionedTaskStateStore {
  private readonly states = new Map<
    InstanceId,
    { revision: number; state: Record<string, unknown>; appliedCommands: Set<string> }
  >()

  init(instanceId: InstanceId, initial: Readonly<Record<string, unknown>>): void {
    this.states.set(instanceId, {
      revision: 0,
      state: { ...initial },
      appliedCommands: new Set<string>(),
    })
  }

  commit(
    cmd: StateCommand,
    liveness: { readonly generation: number; readonly state: LifecycleState },
  ): StateCommitResult {
    if (liveness.state !== 'ACTIVE' || cmd.generation !== liveness.generation) {
      return { status: 'revoked', liveGeneration: liveness.generation, lifecycleState: liveness.state }
    }
    const entry = this.states.get(cmd.instanceId)
    if (entry === undefined) {
      return { status: 'revoked', liveGeneration: liveness.generation, lifecycleState: 'DESTROYED' }
    }
    if (entry.appliedCommands.has(cmd.commandId)) {
      return { status: 'duplicate', revision: entry.revision, state: { ...entry.state } }
    }
    if (cmd.expectedRevision !== entry.revision) {
      return { status: 'version_conflict', currentRevision: entry.revision, snapshot: { ...entry.state } }
    }
    entry.state = { ...entry.state, ...cmd.patch }
    entry.revision += 1
    entry.appliedCommands.add(cmd.commandId)
    return { status: 'committed', revision: entry.revision, state: { ...entry.state } }
  }

  purge(instanceId: InstanceId): void {
    this.states.delete(instanceId)
  }
}

// ---------------------------------------------------------------------------
// Persisted Lifecycle Ledger, CAS Revocation & Crash-Recoverable Finalizer
// ---------------------------------------------------------------------------

export interface ExternalResourceReconciler {
  /**
   * Idempotently reclaims external resources (sandbox, remote MCP session, etc.)
   * identified by `externalResourceId`, including across process restarts where
   * the original in-memory `AgentHandle` is gone.
   */
  reclaim(
    resourceId: string,
  ): Promise<
    | { readonly cleaned: true; readonly receiptId: string }
    | { readonly cleaned: false; readonly reason: string }
  >
}

export interface PersistedTeardownPlan {
  readonly drainPlanId: string
  readonly instanceId: InstanceId
  readonly sessionId: SessionId
  readonly userId: string
  readonly externalResourceId: string
  readonly approvedWrites: readonly AdjudicatedBucketWrite[]
  phase: 'REVOKING' | 'DRAINING' | 'CLEANING' | 'VERIFYING' | 'CLEANUP_PENDING' | 'DESTROYED'
  retries: number
  disposed: boolean
  externalCleanupReceiptId?: string
  vaultReceiptId?: string
  tempPurged: boolean
  schedulesCancelled: boolean
}

interface PersistedLedgerData {
  sessionToInstance: Record<SessionId, InstanceId>
  tombstones: Record<InstanceId, { readonly sessionId: SessionId; readonly sealedAtMs: number; readonly drainPlanId: string }>
  generations: Record<InstanceId, number>
  appliedOps: Record<string, number>
  teardownPlans: Record<InstanceId, PersistedTeardownPlan>
}

export class PersonalLifecycleController {
  private readonly runtime: MiniDshRuntime
  private readonly vault: PersonalVaultService
  private readonly consent: OutOfBandConsentService
  private readonly taskStates: RevisionedTaskStateStore
  private readonly ledgerPath: string
  private readonly externalReconciler: ExternalResourceReconciler | undefined

  private readonly instances = new Map<InstanceId, InstanceRecord>()
  private readonly handles = new Map<InstanceId, AgentHandle>()
  private readonly generationAbortControllers = new Map<InstanceId, AbortController>()
  private readonly schedules = new Map<InstanceId, Set<string>>()
  private readonly activeReconciliations = new Map<InstanceId, Promise<boolean>>()
  private ledger: PersistedLedgerData

  constructor(deps: {
    readonly runtime: MiniDshRuntime
    readonly vault: PersonalVaultService
    readonly consent: OutOfBandConsentService
    readonly taskStates: RevisionedTaskStateStore
    readonly ledgerPath: string
    readonly externalReconciler?: ExternalResourceReconciler
  }) {
    this.runtime = deps.runtime
    this.vault = deps.vault
    this.consent = deps.consent
    this.taskStates = deps.taskStates
    this.ledgerPath = deps.ledgerPath
    this.externalReconciler = deps.externalReconciler
    this.ledger = this.loadLedger()

    // Anti-resurrection & teardown-in-progress admission guard on all DSH activation paths
    this.runtime.registerResumeGuard((sessionId) => {
      const instanceId = this.ledger.sessionToInstance[sessionId]
      if (instanceId === undefined) return
      if (this.ledger.tombstones[instanceId] !== undefined) {
        throw new Error(
          `anti-resurrection tombstone guard: instance "${instanceId}" (session "${sessionId}") is DESTROYED`,
        )
      }
      const plan = this.ledger.teardownPlans[instanceId]
      const rec = this.instances.get(instanceId)
      if (plan !== undefined || this.isTeardownPipelineState(rec?.state)) {
        throw new Error(
          `anti-resurrection teardown guard: instance "${instanceId}" (session "${sessionId}") is tearing down (${plan?.phase ?? rec?.state ?? 'TEARDOWN'})`,
        )
      }
    })

    // Synchronous anti-TOCTOU gate right before tool body invocation
    this.runtime.registerDispatchGate((exec) => {
      const instanceId = this.ledger.sessionToInstance[exec.agent.id]
      if (instanceId === undefined) return null
      const rec = this.instances.get(instanceId)
      if (this.isDestroyed(instanceId) || rec === undefined || rec.state !== 'ACTIVE') {
        return { kind: 'deny', reason: `instance "${instanceId}" is not active at dispatch` }
      }
      if (exec.leaseGeneration === undefined) {
        return { kind: 'deny', reason: 'missing required leaseGeneration in trusted execution context' }
      }
      if (exec.leaseGeneration !== rec.generation) {
        return { kind: 'deny', reason: `stale leaseGeneration ${exec.leaseGeneration} at dispatch (live=${rec.generation})` }
      }
      return null
    })
  }

  private loadLedger(): PersistedLedgerData {
    if (existsSync(this.ledgerPath)) {
      return JSON.parse(readFileSync(this.ledgerPath, 'utf8')) as PersistedLedgerData
    }
    return {
      sessionToInstance: {},
      tombstones: {},
      generations: {},
      appliedOps: {},
      teardownPlans: {},
    }
  }

  private saveLedger(): void {
    mkdirSync(dirname(this.ledgerPath), { recursive: true })
    writeFileSync(this.ledgerPath, JSON.stringify(this.ledger, null, 2), 'utf8')
  }

  isDestroyed(instanceId: InstanceId): boolean {
    return this.ledger.tombstones[instanceId] !== undefined
  }

  getInstance(instanceId: InstanceId): InstanceRecord | undefined {
    return this.instances.get(instanceId)
  }

  getTeardownPlan(instanceId: InstanceId): Readonly<PersistedTeardownPlan> | undefined {
    return this.ledger.teardownPlans[instanceId]
  }

  getGenerationSignal(instanceId: InstanceId): AbortSignal {
    let ctrl = this.generationAbortControllers.get(instanceId)
    if (ctrl === undefined) {
      ctrl = new AbortController()
      this.generationAbortControllers.set(instanceId, ctrl)
    }
    return ctrl.signal
  }

  getActiveSchedules(instanceId: InstanceId): readonly string[] {
    return [...(this.schedules.get(instanceId) ?? [])]
  }

  /**
   * Derive an isolated personal agent using DSH's pre-publication `AgentSetup`
   * hook so tool restrictions and `tools/pre-execute` PEP bind BEFORE publication.
   */
  async deriveInstance(params: {
    readonly userId: string
    readonly blueprintId: string
    readonly allowedTools: readonly string[]
    readonly allowedCategories: readonly string[]
    readonly initialTaskState?: Readonly<Record<string, unknown>>
  }): Promise<{ readonly record: InstanceRecord; readonly handle: AgentHandle }> {
    const instanceId = `inst-${params.blueprintId}-${randomUUID().slice(0, 8)}`
    const sessionId = `sess-${instanceId}`
    const externalResourceId = `ext-res-${instanceId}`
    const record: InstanceRecord = {
      instanceId,
      sessionId,
      userId: params.userId,
      blueprintId: params.blueprintId,
      externalResourceId,
      generation: 1,
      state: 'ACTIVE',
      allowedTools: [...params.allowedTools],
      allowedCategories: [...params.allowedCategories],
    }

    this.ledger.sessionToInstance[sessionId] = instanceId
    this.ledger.generations[instanceId] = 1
    this.saveLedger()

    const handle = await this.runtime.create({
      sessionId,
      meta: { agentPreset: params.blueprintId },
      setup: (agentCtx) => {
        // Bind allowlist and CAS generation PEP BEFORE agent is published!
        agentCtx.tools.restrict({ allow: record.allowedTools })
        agentCtx.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
          if (this.isDestroyed(instanceId) || record.state !== 'ACTIVE') {
            return { kind: 'deny', reason: `instance "${instanceId}" is ${record.state}` }
          }
          if (exec.leaseGeneration === undefined) {
            return { kind: 'deny', reason: 'missing required leaseGeneration in execution context' }
          }
          if (exec.leaseGeneration !== record.generation) {
            return {
              kind: 'deny',
              reason: `stale lease generation ${exec.leaseGeneration} (live=${record.generation})`,
            }
          }
          return next()
        })
        return {
          commit: () => {
            if (this.isDestroyed(instanceId)) {
              throw new Error(`instance "${instanceId}" tombstoned during setup`)
            }
          },
        }
      },
    })

    this.instances.set(instanceId, record)
    this.handles.set(instanceId, handle)
    this.generationAbortControllers.set(instanceId, new AbortController())
    this.schedules.set(instanceId, new Set<string>())
    this.taskStates.init(instanceId, params.initialTaskState ?? {})
    return { record, handle }
  }

  registerSchedule(instanceId: InstanceId, jobId: string): void {
    const rec = this.instances.get(instanceId)
    if (rec === undefined || this.isDestroyed(instanceId) || rec.state !== 'ACTIVE') {
      throw new Error(`cannot bind schedule to non-active instance "${instanceId}"`)
    }
    this.schedules.get(instanceId)?.add(jobId)
  }

  /**
   * CAS generation bump with `expectedGeneration` + idempotent `operationId`.
   * Immediately aborts the prior generation's AbortController to cancel in-flight calls.
   */
  bumpGeneration(params: {
    readonly instanceId: InstanceId
    readonly expectedGeneration: number
    readonly operationId: string
  }): CasBumpResult {
    const opKey = JSON.stringify([params.instanceId, params.operationId])
    const priorGen = this.ledger.appliedOps[opKey]
    if (priorGen !== undefined) {
      return { status: 'duplicate', generation: priorGen }
    }
    if (this.isDestroyed(params.instanceId)) {
      return { status: 'destroyed', generation: this.ledger.generations[params.instanceId] ?? 0 }
    }
    const rec = this.instances.get(params.instanceId)
    if (rec === undefined) {
      return { status: 'conflict', currentGeneration: 0, currentState: 'DESTROYED' }
    }
    if (rec.generation !== params.expectedGeneration) {
      return { status: 'conflict', currentGeneration: rec.generation, currentState: rec.state }
    }
    const committedGeneration = rec.generation + 1
    rec.generation = committedGeneration
    this.ledger.generations[params.instanceId] = committedGeneration
    this.ledger.appliedOps[opKey] = committedGeneration
    this.saveLedger()

    // Install the fresh controller BEFORE firing abort() on the superseded one so synchronous
    // abort listeners that invoke bumpGeneration()/getGenerationSignal() never lose the new controller.
    const previousCtrl = this.generationAbortControllers.get(params.instanceId)
    this.generationAbortControllers.set(params.instanceId, new AbortController())
    previousCtrl?.abort(new Error('generation revoked'))

    return { status: 'bumped', generation: committedGeneration }
  }

  pauseInstance(instanceId: InstanceId): void {
    const rec = this.instances.get(instanceId)
    if (
      rec === undefined
      || this.isDestroyed(instanceId)
      || this.ledger.teardownPlans[instanceId] !== undefined
      || rec.state !== 'ACTIVE'
    ) {
      throw new Error(`cannot pause instance "${instanceId}" from state "${rec?.state ?? 'MISSING'}"`)
    }
    rec.state = 'PAUSED'
  }

  private isTeardownPipelineState(state: LifecycleState | undefined): boolean {
    return (
      state === 'TEARDOWN_APPROVED'
      || state === 'REVOKING'
      || state === 'DRAINING'
      || state === 'CLEANING'
      || state === 'VERIFYING'
      || state === 'CLEANUP_PENDING'
      || state === 'DESTROYED'
    )
  }

  /** Only transitions pre-teardown instances to FAILED; teardown pipeline & DESTROYED are irreversible. */
  markFailed(instanceId: InstanceId): void {
    const rec = this.instances.get(instanceId)
    if (rec === undefined) throw new Error(`instance "${instanceId}" not found`)
    if (this.isDestroyed(instanceId) || rec.state === 'DESTROYED') {
      throw new Error(`cannot transition terminal DESTROYED instance "${instanceId}" to FAILED`)
    }
    if (this.ledger.teardownPlans[instanceId] !== undefined || this.isTeardownPipelineState(rec.state)) {
      throw new Error(`cannot mark instance "${instanceId}" FAILED once permanent teardown started (${rec.state})`)
    }
    if (
      rec.state !== 'ACTIVE'
      && rec.state !== 'PAUSED'
      && rec.state !== 'EMERGENCY_FROZEN'
      && rec.state !== 'TEARDOWN_PREVIEW'
    ) {
      throw new Error(`cannot mark instance "${instanceId}" FAILED from state "${rec.state}"`)
    }
    delete rec.previousState
    rec.state = 'FAILED'
  }

  /** Emergency stop immediately freezes permissions via CAS; never alters active teardown or DESTROYED state. */
  emergencyStop(instanceId: InstanceId, operationId: string): CasBumpResult {
    const rec = this.instances.get(instanceId)
    if (this.isDestroyed(instanceId) || rec?.state === 'DESTROYED') {
      return { status: 'destroyed', generation: this.ledger.generations[instanceId] ?? 0 }
    }
    if (rec === undefined) {
      return { status: 'conflict', currentGeneration: 0, currentState: 'DESTROYED' }
    }
    if (this.ledger.teardownPlans[instanceId] !== undefined || this.isTeardownPipelineState(rec.state)) {
      return { status: 'conflict', currentGeneration: rec.generation, currentState: rec.state }
    }
    const cas = this.bumpGeneration({
      instanceId,
      expectedGeneration: rec.generation,
      operationId,
    })
    // Re-read state AFTER bumpGeneration() because synchronous abort listeners may have
    // initiated permanent teardown or sealed DESTROYED during abort().
    const refreshed = this.instances.get(instanceId)
    if (this.isDestroyed(instanceId) || refreshed === undefined || refreshed.state === 'DESTROYED') {
      return { status: 'destroyed', generation: this.ledger.generations[instanceId] ?? rec.generation }
    }
    if (this.ledger.teardownPlans[instanceId] !== undefined || this.isTeardownPipelineState(refreshed.state)) {
      return { status: 'conflict', currentGeneration: refreshed.generation, currentState: refreshed.state }
    }
    if (cas.status === 'bumped' || cas.status === 'duplicate') {
      delete refreshed.previousState
      refreshed.state = 'EMERGENCY_FROZEN'
      this.schedules.get(instanceId)?.clear()
    }
    return cas
  }

  enterTeardownPreview(instanceId: InstanceId): void {
    const rec = this.instances.get(instanceId)
    if (rec === undefined) throw new Error(`instance "${instanceId}" not found`)
    if (this.isDestroyed(instanceId) || rec.state === 'DESTROYED') {
      throw new Error(`cannot enter TEARDOWN_PREVIEW for terminal DESTROYED instance "${instanceId}"`)
    }
    if (
      this.ledger.teardownPlans[instanceId] !== undefined
      || (
        rec.state !== 'ACTIVE'
        && rec.state !== 'PAUSED'
        && rec.state !== 'FAILED'
        && rec.state !== 'EMERGENCY_FROZEN'
      )
    ) {
      throw new Error(`cannot enter TEARDOWN_PREVIEW from state "${rec.state}"`)
    }
    rec.previousState = rec.state
    rec.state = 'TEARDOWN_PREVIEW'
  }

  /** Restores exact `previousState` (never revives PAUSED/FAILED/EMERGENCY_FROZEN into ACTIVE). */
  cancelTeardownPreview(instanceId: InstanceId): LifecycleState {
    const rec = this.instances.get(instanceId)
    if (rec === undefined || rec.state !== 'TEARDOWN_PREVIEW' || rec.previousState === undefined) {
      throw new Error(`instance "${instanceId}" is not in TEARDOWN_PREVIEW`)
    }
    rec.state = rec.previousState
    delete rec.previousState
    return rec.state
  }

  /**
   * Persisted 5-phase teardown with crash/fault resilience:
   * - If `handle.dispose()` throws during DRAINING, plan transitions to `CLEANUP_PENDING`
   *   and `reconcilePending()` re-executes disposal before verifying & sealing.
   * - Never seals a tombstone unless all verification checks pass.
   */
  async executeApprovedTeardown(params: {
    readonly instanceId: InstanceId
    readonly drainPlanId: string
    readonly receiptId: string
    readonly approvedWrites: readonly AdjudicatedBucketWrite[]
    readonly simulateCrashAfterCleaning?: boolean
  }): Promise<PersistedTeardownPlan> {
    const rec = this.instances.get(params.instanceId)
    if (rec === undefined || rec.state !== 'TEARDOWN_PREVIEW') {
      throw new Error(`instance "${params.instanceId}" must be in TEARDOWN_PREVIEW`)
    }
    const planDigest = digestPayload({ drainPlanId: params.drainPlanId, writes: params.approvedWrites })
    const valid = this.consent.verify(params.receiptId, {
      userId: rec.userId,
      instanceId: params.instanceId,
      action: 'teardown',
      planDigest,
    })
    if (!valid) {
      throw new Error('invalid out-of-band teardown consent receipt')
    }

    if (this.activeReconciliations.has(rec.instanceId)) {
      throw new Error(`teardown/reconciliation already active for instance "${rec.instanceId}"`)
    }

    // Register per-instance single-flight lock BEFORE persisting plan or firing synchronous
    // abort listeners in bumpGeneration(), preventing re-entrant reconcilePending() double-dispose.
    let resolveTail!: (sealed: boolean) => void
    const tailGate = new Promise<boolean>(r => { resolveTail = r })
    this.activeReconciliations.set(rec.instanceId, tailGate)

    let plan!: PersistedTeardownPlan
    try {
      rec.state = 'TEARDOWN_APPROVED'
      plan = {
        drainPlanId: params.drainPlanId,
        instanceId: rec.instanceId,
        sessionId: rec.sessionId,
        userId: rec.userId,
        externalResourceId: rec.externalResourceId,
        approvedWrites: [...params.approvedWrites],
        phase: 'REVOKING',
        retries: 0,
        disposed: false,
        tempPurged: false,
        schedulesCancelled: false,
      }
      this.ledger.teardownPlans[rec.instanceId] = plan
      this.saveLedger()

      // Phase 1: REVOKING
      rec.state = 'REVOKING'
      this.bumpGeneration({
        instanceId: rec.instanceId,
        expectedGeneration: rec.generation,
        operationId: `teardown-revoke:${params.drainPlanId}`,
      })
      this.schedules.get(rec.instanceId)?.clear()
      plan.schedulesCancelled = true
      plan.phase = 'DRAINING'
      this.saveLedger()

      // Phase 2: DRAINING (dispose DSH handle & external resource; failures drop safely into CLEANUP_PENDING)
      rec.state = 'DRAINING'
      const drained = await this.tryDisposeHandle(plan, rec)
      if (!drained || this.isPlanTerminal(plan)) {
        resolveTail(this.isPlanTerminal(plan))
        return plan
      }

      // Phase 3: CLEANING (idempotent Vault commit + purge temp TaskState)
      plan.phase = 'CLEANING'
      rec.state = 'CLEANING'
      const receipt = this.vault.commitAtTeardown(rec.userId, plan.drainPlanId, plan.approvedWrites)
      plan.vaultReceiptId = receipt.drainPlanId
      this.taskStates.purge(rec.instanceId)
      plan.tempPurged = true
      if (params.simulateCrashAfterCleaning === true) {
        this.setPendingState(plan, rec)
        resolveTail(false)
        return plan
      }

      const finalPlan = this.finishVerificationAndSeal(plan, rec)
      resolveTail(finalPlan.phase === 'DESTROYED')
      return finalPlan
    } catch (err) {
      resolveTail(false)
      throw err
    } finally {
      if (this.activeReconciliations.get(rec.instanceId) === tailGate) {
        this.activeReconciliations.delete(rec.instanceId)
      }
    }
  }

  /**
   * Reconciles persisted CLEANUP_PENDING teardown plans with per-instance single-flight
   * concurrency control and terminal-state guards so concurrent calls never double-dispose
   * or regress `DESTROYED` back to `CLEANUP_PENDING`.
   */
  async reconcilePending(): Promise<string[]> {
    const sealed: string[] = []
    for (const plan of Object.values(this.ledger.teardownPlans)) {
      if (this.isPlanTerminal(plan)) continue

      const inflight = this.activeReconciliations.get(plan.instanceId)
      if (inflight !== undefined) {
        await inflight
        continue
      }

      let resolveRun!: (didSeal: boolean) => void
      const runGate = new Promise<boolean>(r => { resolveRun = r })
      this.activeReconciliations.set(plan.instanceId, runGate)
      try {
        const didSeal = await this.reconcilePlanLocked(plan)
        resolveRun(didSeal)
        if (didSeal) {
          sealed.push(plan.instanceId)
        }
      } catch (err) {
        resolveRun(false)
        throw err
      } finally {
        if (this.activeReconciliations.get(plan.instanceId) === runGate) {
          this.activeReconciliations.delete(plan.instanceId)
        }
      }
    }
    return sealed
  }

  private isPlanTerminal(plan: PersistedTeardownPlan): boolean {
    return plan.phase === 'DESTROYED' || this.isDestroyed(plan.instanceId)
  }

  private setPendingState(plan: PersistedTeardownPlan, rec: InstanceRecord | undefined): void {
    if (this.isPlanTerminal(plan)) return
    plan.phase = 'CLEANUP_PENDING'
    if (rec !== undefined && rec.state !== 'DESTROYED') {
      rec.state = 'CLEANUP_PENDING'
    }
    this.saveLedger()
  }

  private async reconcilePlanLocked(plan: PersistedTeardownPlan): Promise<boolean> {
    if (this.isPlanTerminal(plan)) return false
    plan.retries += 1
    const rec = this.instances.get(plan.instanceId)

    // Retry schedules & DRAINING if handle/external cleanup was not yet verified complete
    this.schedules.get(plan.instanceId)?.clear()
    plan.schedulesCancelled = true
    const needsExternalReceipt =
      this.externalReconciler !== undefined
      && (typeof plan.externalCleanupReceiptId !== 'string' || plan.externalCleanupReceiptId.trim().length === 0)
    if (!plan.disposed || needsExternalReceipt || this.runtime.get(plan.sessionId) !== undefined) {
      const drained = await this.tryDisposeHandle(plan, rec)
      if (!drained) {
        return false
      }
    }

    if (this.isPlanTerminal(plan)) return false

    // Retry CLEANING idempotently
    plan.phase = 'CLEANING'
    if (rec !== undefined && rec.state !== 'DESTROYED') rec.state = 'CLEANING'
    const receipt = this.vault.commitAtTeardown(plan.userId, plan.drainPlanId, plan.approvedWrites)
    plan.vaultReceiptId = receipt.drainPlanId
    this.taskStates.purge(plan.instanceId)
    plan.tempPurged = true

    const finalPlan = this.finishVerificationAndSeal(plan, rec)
    return finalPlan.phase === 'DESTROYED'
  }

  private async tryDisposeHandle(
    plan: PersistedTeardownPlan,
    rec: InstanceRecord | undefined,
  ): Promise<boolean> {
    if (this.isPlanTerminal(plan)) return true

    const handle = this.handles.get(plan.instanceId)
    const hadInProcessHandle = handle !== undefined
    if (handle !== undefined) {
      try {
        await handle.dispose()
        this.handles.delete(plan.instanceId)
      } catch {
        this.setPendingState(plan, rec)
        return false
      }
    }

    if (this.isPlanTerminal(plan)) return true

    if (this.runtime.get(plan.sessionId) !== undefined) {
      this.setPendingState(plan, rec)
      return false
    }

    // Cross-restart or configured external-resource verification:
    // If the original in-process handle is gone while `plan.disposed` is still false,
    // fail closed in CLEANUP_PENDING until `externalReconciler.reclaim()` confirms cleanup.
    if (!hadInProcessHandle || this.externalReconciler !== undefined) {
      if (this.externalReconciler === undefined) {
        this.setPendingState(plan, rec)
        return false
      }
      try {
        const rawOutcome: unknown = await this.externalReconciler.reclaim(plan.externalResourceId)
        if (this.isPlanTerminal(plan)) return true
        if (
          typeof rawOutcome !== 'object'
          || rawOutcome === null
          || (rawOutcome as { cleaned?: unknown }).cleaned !== true
          || typeof (rawOutcome as { receiptId?: unknown }).receiptId !== 'string'
          || (rawOutcome as { receiptId: string }).receiptId.trim().length === 0
        ) {
          this.setPendingState(plan, rec)
          return false
        }
        plan.externalCleanupReceiptId = (rawOutcome as { receiptId: string }).receiptId.trim()
      } catch {
        this.setPendingState(plan, rec)
        return false
      }
    }

    if (this.isPlanTerminal(plan)) return true
    plan.disposed = true
    this.saveLedger()
    return true
  }

  private finishVerificationAndSeal(
    plan: PersistedTeardownPlan,
    rec: InstanceRecord | undefined,
  ): PersistedTeardownPlan {
    if (this.isPlanTerminal(plan)) return plan

    plan.phase = 'VERIFYING'
    if (rec !== undefined && rec.state !== 'DESTROYED') rec.state = 'VERIFYING'
    const liveAgent = this.runtime.get(plan.sessionId)
    const remainingSchedules = this.schedules.get(plan.instanceId)?.size ?? 0
    const missingExternalReceipt =
      this.externalReconciler !== undefined
      && (typeof plan.externalCleanupReceiptId !== 'string' || plan.externalCleanupReceiptId.trim().length === 0)
    if (
      liveAgent !== undefined
      || remainingSchedules > 0
      || !plan.tempPurged
      || !plan.disposed
      || missingExternalReceipt
    ) {
      this.setPendingState(plan, rec)
      return plan
    }

    plan.phase = 'DESTROYED'
    if (rec !== undefined) rec.state = 'DESTROYED'
    this.ledger.tombstones[plan.instanceId] = {
      sessionId: plan.sessionId,
      sealedAtMs: Date.now(),
      drainPlanId: plan.drainPlanId,
    }
    this.saveLedger()
    return plan
  }
}
