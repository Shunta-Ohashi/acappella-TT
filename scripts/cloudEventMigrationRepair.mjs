import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export const OLD_CLOUD_EVENT_MIGRATION_VERSION = '20261007120000'
export const NEW_CLOUD_EVENT_MIGRATION_VERSION = '20261008110000'

const AUTH_WORKSPACE_MIGRATION_VERSION = '20261007'
// Accept a later version here only when the preflight verifies its catalog contract.
const LATER_MIGRATIONS = {
  authorizedDelete: '20261008120000',
  rpcOnlyDelete: '20261008130000',
  authorizedPage: '20261008140000',
  authorizedSave: '20261008150000',
  rpcOnlySave: '20261008160000',
  workspaceGeneration: '20261008170000',
  workspaceMasterFoundation: '20261012100000',
  workspaceMasterContracts: '20261012110000',
  workspaceMasterBackfill: '20261013100000',
  cloudEventV2Persistence: '20261013110000',
  cloudV2CutoverInspection: '20261014100000',
  cloudV2AtomicCutover: '20261015100000',
  liveTimetableFoundation: '20261019154519',
  liveTimetableOperatorUi: '20261021050414',
  liveTimetablePublicViewManagement: '20261127141022',
  liveTimetablePublicViewExecuteGuard: '20261202060505',
}

const LATER_MIGRATION_VERSIONS = Object.values(LATER_MIGRATIONS)

export const KNOWN_CLOUD_EVENT_MIGRATION_VERSIONS = [
  AUTH_WORKSPACE_MIGRATION_VERSION,
  OLD_CLOUD_EVENT_MIGRATION_VERSION,
  NEW_CLOUD_EVENT_MIGRATION_VERSION,
  ...LATER_MIGRATION_VERSIONS,
]

const KNOWN_CLOUD_EVENT_MIGRATION_VERSION_SET = new Set(
  KNOWN_CLOUD_EVENT_MIGRATION_VERSIONS,
)

export const REQUIRED_BASE_SCHEMA_CHECKS = [
  'columns',
  'primaryKey',
  'workspaceForeignKey',
  'eventIdCheck',
  'eventNameCheck',
  'revisionCheck',
  'strictSnapshotCheck',
  'updatedAtIndex',
  'initializeFunction',
  'protectFunction',
  'initializeTrigger',
  'protectTrigger',
  'rowLevelSecurity',
  'policies',
]

export const REQUIRED_AUTH_WORKSPACE_SCHEMA_CHECKS = [
  'authUsersReference',
  'profilesColumns',
  'workspacesColumns',
  'workspaceMembersColumns',
  'profilesPrimaryKey',
  'workspacesPrimaryKey',
  'workspaceMembersPrimaryKey',
  'profilesUserForeignKey',
  'workspaceMemberUserForeignKey',
  'workspaceMemberWorkspaceForeignKey',
  'profileNameCheck',
  'workspaceNameCheck',
  'workspaceMemberRoleCheck',
  'updatedAtFunction',
  'updatedAtTriggers',
  'workspaceMemberUserIndex',
  'rowLevelSecurity',
  'policies',
  'tablePrivileges',
  'columnPrivileges',
]

export const REQUIRED_LATER_SCHEMA_CHECKS = [
  'authorizedDeleteFunction',
  'authorizedDeleteSecurityDefiner',
  'deleteFunctionPermissionCatalogReady',
  'authenticatedDeleteExecute',
  'publicDeleteExecute',
  'anonDeleteExecute',
  'serviceRoleDeleteExecute',
  'authorizedPageIndex',
  'authorizedPageFunction',
  'authorizedPageSecurityDefiner',
  'pageFunctionPermissionCatalogReady',
  'authenticatedPageExecute',
  'publicPageExecute',
  'anonPageExecute',
  'serviceRolePageExecute',
  'workspaceGenerationTable',
  'workspaceGenerationFunctions',
  'workspaceGenerationTriggers',
  'authorizedPageGenerationGuard',
  'authorizedSaveFunction',
  'authorizedSaveSecurityDefiner',
  'saveFunctionPermissionCatalogReady',
  'serviceRoleSaveExecute',
  'publicSaveExecute',
  'anonSaveExecute',
  'authenticatedSaveExecute',
  'authenticatedSelect',
  'authenticatedInsert',
  'authenticatedUpdate',
  'authenticatedDelete',
  'authenticatedColumnInsert',
  'authenticatedColumnUpdate',
  'permissionCatalogReady',
  'anonTableWrite',
  'anonColumnWrite',
  'publicTableWrite',
  'publicColumnWrite',
  'workspaceMasterTables',
  'workspaceMasterConstraints',
  'workspaceMasterStateInitializer',
  'workspaceMasterMetadataTriggers',
  'workspaceMasterGenerationTriggers',
  'workspaceMasterRowLevelSecurity',
  'workspaceMasterPrivileges',
  'workspaceMasterContractFunctions',
  'workspaceMasterContractPrivileges',
  'workspaceMasterBackfillContract',
  'cloudEventV2PersistenceContract',
  'cloudV2CutoverInspectionContract',
  'cloudV2AtomicCutoverContract',
  'liveTimetableFoundationContract',
  'liveTimetableOperatorUiContract',
  'liveTimetablePublicViewManagementContract',
]

const isRecord = value =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasBooleanProperties = (value, keys) =>
  isRecord(value) && keys.every(key => typeof value[key] === 'boolean')

const isInspection = value =>
  isRecord(value) &&
  isRecord(value.target) &&
  typeof value.target.database === 'string' &&
  typeof value.target.currentUser === 'string' &&
  typeof value.historyTableExists === 'boolean' &&
  Array.isArray(value.appliedVersions) &&
  value.appliedVersions.every(version => typeof version === 'string') &&
  typeof value.authWorkspaceReady === 'boolean' &&
  hasBooleanProperties(
    value.authWorkspaceChecks,
    REQUIRED_AUTH_WORKSPACE_SCHEMA_CHECKS,
  ) &&
  value.authWorkspaceReady === REQUIRED_AUTH_WORKSPACE_SCHEMA_CHECKS.every(
    check => value.authWorkspaceChecks[check],
  ) &&
  typeof value.cloudEventsExists === 'boolean' &&
  hasBooleanProperties(value.baseSchemaChecks, REQUIRED_BASE_SCHEMA_CHECKS) &&
  hasBooleanProperties(value.laterSchema, REQUIRED_LATER_SCHEMA_CHECKS) &&
  isRecord(value.cloudData) &&
  Number.isSafeInteger(value.cloudData.rowCount) &&
  value.cloudData.rowCount >= 0 &&
  typeof value.cloudData.digest === 'string' &&
  isRecord(value.workspaceMasterData) &&
  Number.isSafeInteger(value.workspaceMasterData.rowCount) &&
  value.workspaceMasterData.rowCount >= 0 &&
  typeof value.workspaceMasterData.digest === 'string' &&
  isRecord(value.liveTimetableData) &&
  Number.isSafeInteger(value.liveTimetableData.rowCount) &&
  value.liveTimetableData.rowCount >= 0 &&
  typeof value.liveTimetableData.digest === 'string'

const compareExpected = (mismatches, actual, expected, label) => {
  if (actual !== expected) {
    mismatches.push(`${label}: expected ${expected}, received ${actual}`)
  }
}

export const analyzeCloudEventMigrationInspection = inspection => {
  if (!isInspection(inspection)) {
    return {
      kind: 'unknown',
      repairCommands: [],
      mismatches: ['inspection output does not match the expected schema'],
    }
  }

  const versionCounts = new Map()
  for (const version of inspection.appliedVersions) {
    versionCounts.set(version, (versionCounts.get(version) ?? 0) + 1)
  }
  const duplicateVersions = [...versionCounts]
    .filter(([, count]) => count > 1)
    .map(([version]) => version)
    .sort()
  const unknownVersions = [...versionCounts.keys()]
    .filter(version => !KNOWN_CLOUD_EVENT_MIGRATION_VERSION_SET.has(version))
    .sort()

  const applied = new Set(inspection.appliedVersions)
  const oldApplied = applied.has(OLD_CLOUD_EVENT_MIGRATION_VERSION)
  const newApplied = applied.has(NEW_CLOUD_EVENT_MIGRATION_VERSION)
  const laterApplied = Object.fromEntries(Object.entries(LATER_MIGRATIONS).map(
    ([name, version]) => [name, applied.has(version)],
  ))
  const mismatches = []

  if (duplicateVersions.length > 0) {
    mismatches.push(`duplicate migration history versions: ${duplicateVersions.join(', ')}`)
  }
  if (unknownVersions.length > 0) {
    mismatches.push(`unknown migration history versions: ${unknownVersions.join(', ')}`)
  }

  let missingEarlierLaterMigration = false
  for (const version of LATER_MIGRATION_VERSIONS) {
    if (!applied.has(version)) {
      missingEarlierLaterMigration = true
    } else if (missingEarlierLaterMigration) {
      mismatches.push(`later migration history is not a prefix at version ${version}`)
    }
  }

  if (!inspection.historyTableExists && inspection.appliedVersions.length > 0) {
    mismatches.push('migration history rows were reported without a history table')
  }

  if (!inspection.cloudEventsExists) {
    if (oldApplied || newApplied || Object.values(laterApplied).some(Boolean)) {
      mismatches.push('Cloud Event migration history exists but public.cloud_events is absent')
    }
    if (
      Object.values(inspection.baseSchemaChecks).some(Boolean) ||
      Object.values(inspection.laterSchema).some(Boolean)
    ) {
      mismatches.push('Cloud Event catalog objects exist without public.cloud_events')
    }
  } else {
    for (const check of REQUIRED_AUTH_WORKSPACE_SCHEMA_CHECKS) {
      if (!inspection.authWorkspaceChecks[check]) {
        mismatches.push(`Auth / Workspace schema check failed: ${check}`)
      }
    }
    for (const check of REQUIRED_BASE_SCHEMA_CHECKS) {
      if (!inspection.baseSchemaChecks[check]) {
        mismatches.push(`base schema check failed: ${check}`)
      }
    }
    compareExpected(
      mismatches,
      inspection.laterSchema.authorizedDeleteFunction,
      laterApplied.authorizedDelete,
      'authorized delete function/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authorizedDeleteSecurityDefiner,
      laterApplied.authorizedDelete,
      'authorized delete SECURITY DEFINER/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.deleteFunctionPermissionCatalogReady,
      laterApplied.authorizedDelete,
      'authorized delete permission catalog readiness/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedDeleteExecute,
      laterApplied.authorizedDelete,
      'authenticated authorized delete EXECUTE privilege/history',
    )
    for (const check of [
      'publicDeleteExecute',
      'anonDeleteExecute',
      'serviceRoleDeleteExecute',
    ]) {
      compareExpected(
        mismatches,
        inspection.laterSchema[check],
        false,
        `${check} privilege`,
      )
    }
    compareExpected(
      mismatches,
      inspection.laterSchema.authorizedPageIndex,
      laterApplied.authorizedPage,
      'authorized page index/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authorizedPageFunction,
      laterApplied.authorizedPage,
      'authorized page function/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authorizedPageSecurityDefiner,
      laterApplied.authorizedPage,
      'authorized page SECURITY DEFINER/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.pageFunctionPermissionCatalogReady,
      laterApplied.authorizedPage,
      'authorized page permission catalog readiness/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedPageExecute,
      laterApplied.authorizedPage,
      'authenticated authorized page EXECUTE privilege/history',
    )
    for (const check of [
      'publicPageExecute',
      'anonPageExecute',
      'serviceRolePageExecute',
    ]) {
      compareExpected(
        mismatches,
        inspection.laterSchema[check],
        false,
        `${check} privilege`,
      )
    }
    for (const check of [
      'workspaceGenerationTable',
      'workspaceGenerationFunctions',
      'workspaceGenerationTriggers',
      'authorizedPageGenerationGuard',
    ]) {
      compareExpected(
        mismatches,
        inspection.laterSchema[check],
        laterApplied.workspaceGeneration,
        `${check}/history`,
      )
    }
    for (const check of [
      'workspaceMasterTables',
      'workspaceMasterConstraints',
      'workspaceMasterStateInitializer',
      'workspaceMasterMetadataTriggers',
      'workspaceMasterGenerationTriggers',
      'workspaceMasterRowLevelSecurity',
      'workspaceMasterPrivileges',
    ]) {
      compareExpected(
        mismatches,
        inspection.laterSchema[check],
        laterApplied.workspaceMasterFoundation,
        `${check}/history`,
      )
    }
    for (const check of [
      'workspaceMasterContractFunctions',
      'workspaceMasterContractPrivileges',
    ]) {
      compareExpected(
        mismatches,
        inspection.laterSchema[check],
        laterApplied.workspaceMasterContracts,
        `${check}/history`,
      )
    }
    compareExpected(
      mismatches,
      inspection.laterSchema.workspaceMasterBackfillContract,
      laterApplied.workspaceMasterBackfill,
      'workspaceMasterBackfillContract/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.cloudEventV2PersistenceContract,
      laterApplied.cloudEventV2Persistence,
      'cloudEventV2PersistenceContract/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.cloudV2CutoverInspectionContract,
      laterApplied.cloudV2CutoverInspection,
      'cloudV2CutoverInspectionContract/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.cloudV2AtomicCutoverContract,
      laterApplied.cloudV2AtomicCutover,
      'cloudV2AtomicCutoverContract/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.liveTimetableFoundationContract,
      laterApplied.liveTimetableFoundation,
      'liveTimetableFoundationContract/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.liveTimetableOperatorUiContract,
      laterApplied.liveTimetableOperatorUi,
      'liveTimetableOperatorUiContract/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.liveTimetablePublicViewManagementContract,
      laterApplied.liveTimetablePublicViewManagement,
      'liveTimetablePublicViewManagementContract/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authorizedSaveFunction,
      laterApplied.authorizedSave,
      'authorized save function/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authorizedSaveSecurityDefiner,
      laterApplied.authorizedSave,
      'authorized save SECURITY DEFINER/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.saveFunctionPermissionCatalogReady,
      laterApplied.authorizedSave,
      'authorized save permission catalog readiness/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.serviceRoleSaveExecute,
      laterApplied.authorizedSave,
      'service_role authorized save EXECUTE privilege/history',
    )
    for (const check of [
      'publicSaveExecute',
      'anonSaveExecute',
      'authenticatedSaveExecute',
    ]) {
      compareExpected(
        mismatches,
        inspection.laterSchema[check],
        false,
        `${check} privilege`,
      )
    }
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedSelect,
      true,
      'authenticated SELECT privilege',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedDelete,
      !laterApplied.rpcOnlyDelete,
      'authenticated DELETE privilege/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedInsert,
      !laterApplied.rpcOnlySave,
      'authenticated INSERT privilege/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedUpdate,
      !laterApplied.rpcOnlySave,
      'authenticated UPDATE privilege/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedColumnInsert,
      !laterApplied.rpcOnlySave,
      'authenticated column INSERT privilege/history',
    )
    compareExpected(
      mismatches,
      inspection.laterSchema.authenticatedColumnUpdate,
      !laterApplied.rpcOnlySave,
      'authenticated column UPDATE privilege/history',
    )
    compareExpected(mismatches, inspection.laterSchema.permissionCatalogReady,
      true, 'Cloud Event permission catalog readiness')
    for (const check of [
      'anonTableWrite',
      'anonColumnWrite',
      'publicTableWrite',
      'publicColumnWrite',
    ]) {
      compareExpected(
        mismatches,
        inspection.laterSchema[check],
        false,
        `${check} privilege`,
      )
    }
    if (!oldApplied && !newApplied) {
      mismatches.push('public.cloud_events exists without the old or new base history entry')
    }
    if (!applied.has(AUTH_WORKSPACE_MIGRATION_VERSION)) {
      mismatches.push('Auth / Workspace schema exists without its migration history entry')
    }
  }

  if (mismatches.length > 0) {
    return { kind: 'unknown', repairCommands: [], mismatches }
  }
  if (!inspection.cloudEventsExists && !oldApplied && !newApplied) {
    return { kind: 'fresh', repairCommands: [], mismatches: [] }
  }
  if (oldApplied && !newApplied) {
    return {
      kind: 'old-only',
      repairCommands: [
        { version: NEW_CLOUD_EVENT_MIGRATION_VERSION, status: 'applied' },
        { version: OLD_CLOUD_EVENT_MIGRATION_VERSION, status: 'reverted' },
      ],
      mismatches: [],
    }
  }
  if (!oldApplied && newApplied) {
    return { kind: 'new-only', repairCommands: [], mismatches: [] }
  }
  return {
    kind: 'both',
    repairCommands: [
      { version: OLD_CLOUD_EVENT_MIGRATION_VERSION, status: 'reverted' },
    ],
    mismatches: [],
  }
}

const getNonSecretDatabaseTarget = databaseUrl => {
  try {
    const parsed = new URL(databaseUrl)
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return undefined
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${parsed.port || '5432'}${parsed.pathname}`
  } catch {
    return undefined
  }
}

const createTargetFingerprint = (databaseTarget, inspectedTarget) => createHash('sha256')
  .update(`${databaseTarget}\n${inspectedTarget.database}\n${inspectedTarget.currentUser}`)
  .digest('hex')
  .slice(0, 16)

const sameNonHistoryState = (before, after) =>
  JSON.stringify(before.target) === JSON.stringify(after.target) &&
  before.authWorkspaceReady === after.authWorkspaceReady &&
  JSON.stringify(before.authWorkspaceChecks) ===
    JSON.stringify(after.authWorkspaceChecks) &&
  before.cloudEventsExists === after.cloudEventsExists &&
  JSON.stringify(before.baseSchemaChecks) === JSON.stringify(after.baseSchemaChecks) &&
  JSON.stringify(before.laterSchema) === JSON.stringify(after.laterSchema) &&
  JSON.stringify(before.cloudData) === JSON.stringify(after.cloudData) &&
  JSON.stringify(before.workspaceMasterData) ===
    JSON.stringify(after.workspaceMasterData) &&
  JSON.stringify(before.liveTimetableData) ===
    JSON.stringify(after.liveTimetableData)

const sameMigrationHistory = (expected, actual) =>
  expected.historyTableExists === actual.historyTableExists &&
  JSON.stringify([...expected.appliedVersions].sort()) ===
    JSON.stringify([...actual.appliedVersions].sort())

const sameRepairCommand = (expected, actual) =>
  expected?.version === actual?.version && expected?.status === actual?.status

const getExpectedAppliedVersions = (versions, command) => {
  const expected = new Set(versions)
  if (command.status === 'applied') expected.add(command.version)
  else expected.delete(command.version)
  return [...expected].sort()
}

export const runCloudEventMigrationRepair = async ({
  databaseUrl,
  apply = false,
  resume = false,
  confirmTarget,
  inspectTarget,
  repairMigration,
}) => {
  if (typeof databaseUrl !== 'string' || databaseUrl.trim().length === 0) {
    return { ok: false, code: 'TARGET_REQUIRED' }
  }
  const databaseTarget = getNonSecretDatabaseTarget(databaseUrl)
  if (!databaseTarget) return { ok: false, code: 'INVALID_TARGET' }
  let before
  try {
    before = await inspectTarget(databaseUrl)
  } catch {
    return { ok: false, code: 'INSPECTION_FAILED' }
  }
  if (!isInspection(before)) return { ok: false, code: 'INVALID_INSPECTION' }
  const targetFingerprint = createTargetFingerprint(databaseTarget, before.target)
  const analysis = analyzeCloudEventMigrationInspection(before)
  const plan = {
    targetFingerprint,
    target: before.target,
    state: analysis.kind,
    repairCommands: analysis.repairCommands,
    mismatches: analysis.mismatches,
  }
  if (analysis.kind === 'unknown') {
    return { ok: false, code: 'UNKNOWN_STATE', plan }
  }
  if (!apply || analysis.repairCommands.length === 0) {
    return { ok: true, applied: false, plan }
  }
  if (confirmTarget !== targetFingerprint) {
    return { ok: false, code: 'TARGET_CONFIRMATION_REQUIRED', plan }
  }
  if (analysis.kind === 'both' && !resume) {
    return { ok: false, code: 'EXPLICIT_RESUME_REQUIRED', plan }
  }

  let currentInspection = before
  for (let index = 0; index < analysis.repairCommands.length; index += 1) {
    const command = analysis.repairCommands[index]
    let preMutationInspection
    try {
      preMutationInspection = await inspectTarget(databaseUrl)
    } catch {
      return {
        ok: false,
        code: 'PRE_REPAIR_INSPECTION_FAILED',
        failedCommand: command,
        completedCommands: analysis.repairCommands.slice(0, index),
        plan,
      }
    }
    if (!isInspection(preMutationInspection)) {
      return {
        ok: false,
        code: 'PRE_REPAIR_INSPECTION_FAILED',
        failedCommand: command,
        completedCommands: analysis.repairCommands.slice(0, index),
        plan,
      }
    }
    const preMutationAnalysis = analyzeCloudEventMigrationInspection(
      preMutationInspection,
    )
    if (
      !sameNonHistoryState(before, preMutationInspection) ||
      !sameMigrationHistory(currentInspection, preMutationInspection) ||
      preMutationAnalysis.kind === 'unknown' ||
      !sameRepairCommand(preMutationAnalysis.repairCommands[0], command)
    ) {
      return {
        ok: false,
        code: 'PRE_REPAIR_STATE_CHANGED',
        failedCommand: command,
        completedCommands: analysis.repairCommands.slice(0, index),
        plan,
      }
    }

    let repaired
    try {
      repaired = await repairMigration(databaseUrl, command)
    } catch {
      repaired = { ok: false }
    }
    if (!repaired.ok) {
      return {
        ok: false,
        code: 'REPAIR_FAILED',
        failedCommand: command,
        completedCommands: analysis.repairCommands.slice(0, index),
        plan,
      }
    }

    let nextInspection
    try {
      nextInspection = await inspectTarget(databaseUrl)
    } catch {
      return {
        ok: false,
        code: 'POST_REPAIR_INSPECTION_FAILED',
        completedCommands: analysis.repairCommands.slice(0, index + 1),
        plan,
      }
    }
    if (!isInspection(nextInspection)) {
      return {
        ok: false,
        code: 'POST_REPAIR_INSPECTION_FAILED',
        completedCommands: analysis.repairCommands.slice(0, index + 1),
        plan,
      }
    }
    if (!sameNonHistoryState(before, nextInspection)) {
      return {
        ok: false,
        code: 'NON_HISTORY_STATE_CHANGED',
        completedCommands: analysis.repairCommands.slice(0, index + 1),
        plan,
      }
    }
    const expectedAppliedVersions = getExpectedAppliedVersions(
      preMutationInspection.appliedVersions,
      command,
    )
    if (
      nextInspection.historyTableExists !== preMutationInspection.historyTableExists ||
      JSON.stringify([...nextInspection.appliedVersions].sort()) !==
        JSON.stringify(expectedAppliedVersions)
    ) {
      return {
        ok: false,
        code: 'UNEXPECTED_POST_REPAIR_STATE',
        completedCommands: analysis.repairCommands.slice(0, index + 1),
        plan,
      }
    }
    const nextAnalysis = analyzeCloudEventMigrationInspection(nextInspection)
    const expectedKind = index === analysis.repairCommands.length - 1
      ? 'new-only'
      : 'both'
    if (nextAnalysis.kind !== expectedKind) {
      return {
        ok: false,
        code: 'UNEXPECTED_POST_REPAIR_STATE',
        completedCommands: analysis.repairCommands.slice(0, index + 1),
        plan,
      }
    }
    currentInspection = nextInspection
  }

  return {
    ok: true,
    applied: true,
    completedCommands: analysis.repairCommands,
    plan,
    finalState: analyzeCloudEventMigrationInspection(currentInspection).kind,
  }
}

const execFileAsync = promisify(execFile)

const runExternalCommand = async (command, args) => {
  try {
    const result = await execFileAsync(command, args, {
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    })
    return { ok: true, stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    return {
      ok: false,
      stdout: typeof error?.stdout === 'string' ? error.stdout : '',
      stderr: typeof error?.stderr === 'string' ? error.stderr : '',
    }
  }
}

const preflightSqlPath = fileURLToPath(new URL(
  '../supabase/tests/cloud_event_migration_history_preflight.sql',
  import.meta.url,
))

const inspectWithOfficialTools = async databaseUrl => {
  const listed = await runExternalCommand('supabase', [
    'migration', 'list', '--db-url', databaseUrl,
  ])
  if (!listed.ok) throw new Error('Supabase migration list failed')
  const inspected = await runExternalCommand('psql', [
    '--no-psqlrc', '--quiet', '--no-align', '--tuples-only',
    '--set', 'ON_ERROR_STOP=1', '--dbname', databaseUrl, '--file', preflightSqlPath,
  ])
  if (!inspected.ok) throw new Error('Read-only catalog inspection failed')
  return JSON.parse(inspected.stdout.trim())
}

const repairWithOfficialCli = async (databaseUrl, command) => {
  const result = await runExternalCommand('supabase', [
    'migration', 'repair', command.version,
    '--status', command.status,
    '--db-url', databaseUrl,
  ])
  return { ok: result.ok }
}

const parseArguments = args => {
  const parsed = { apply: false, resume: false }
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === '--apply') parsed.apply = true
    else if (argument === '--resume') parsed.resume = true
    else if (argument === '--db-url-env') parsed.dbUrlEnv = args[++index]
    else if (argument === '--confirm-target') parsed.confirmTarget = args[++index]
    else throw new Error(`Unknown or incomplete argument: ${argument}`)
  }
  return parsed
}

const main = async () => {
  let argumentsValue
  try {
    argumentsValue = parseArguments(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid arguments')
    process.exitCode = 2
    return
  }
  const databaseUrl = argumentsValue.dbUrlEnv
    ? process.env[argumentsValue.dbUrlEnv]
    : undefined
  const result = await runCloudEventMigrationRepair({
    databaseUrl,
    apply: argumentsValue.apply,
    resume: argumentsValue.resume,
    confirmTarget: argumentsValue.confirmTarget,
    inspectTarget: inspectWithOfficialTools,
    repairMigration: repairWithOfficialCli,
  })
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) process.exitCode = 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main()
}
