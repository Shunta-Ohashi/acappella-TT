import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const execFileAsync = promisify(execFile)

const regressionSqlPath = fileURLToPath(new URL(
  '../supabase/tests/cloud_event_migration_history_catalog_regression.sql',
  import.meta.url,
))

const scenarios = [
  ['cloud_anon_table_insert', result => result.laterSchema.anonTableWrite],
  ['cloud_anon_column_insert', result => result.laterSchema.anonColumnWrite],
  ['cloud_anon_column_update', result => result.laterSchema.anonColumnWrite],
  ['cloud_public_table_update', result => result.laterSchema.publicTableWrite],
  ['cloud_public_column_insert', result => result.laterSchema.publicColumnWrite],
  ['cloud_public_column_update', result => result.laterSchema.publicColumnWrite],
  ['cloud_anon_inherited_delete', result => result.laterSchema.anonTableWrite],
  ['cloud_authenticated_inherited_delete', result => result.laterSchema.authenticatedDelete],
  ['cloud_anon_inherited_table_insert', result => result.laterSchema.anonTableWrite],
  ['cloud_anon_inherited_table_update', result => result.laterSchema.anonTableWrite],
  ['cloud_authenticated_inherited_table_insert', result => result.laterSchema.authenticatedInsert],
  ['cloud_authenticated_inherited_table_update', result => result.laterSchema.authenticatedUpdate],
  ['cloud_anon_inherited_column_write', result => result.laterSchema.anonColumnWrite],
  ['cloud_authenticated_inherited_column_write', result => result.laterSchema.authenticatedColumnUpdate],
  ['cloud_anon_column_grant_option', result => result.laterSchema.anonColumnWrite],
  ['delete_function_security_invoker', result => !result.laterSchema.authorizedDeleteSecurityDefiner],
  ['delete_authenticated_execute_missing', result => !result.laterSchema.authenticatedDeleteExecute],
  ['delete_public_execute', result => result.laterSchema.publicDeleteExecute],
  ['delete_anon_execute', result => result.laterSchema.anonDeleteExecute],
  ['delete_service_role_execute', result => result.laterSchema.serviceRoleDeleteExecute],
  ['delete_anon_inherited_execute', result => result.laterSchema.anonDeleteExecute],
  ['page_function_security_invoker', result => !result.laterSchema.authorizedPageSecurityDefiner],
  ['page_authenticated_execute_missing', result => !result.laterSchema.authenticatedPageExecute],
  ['page_public_execute', result => result.laterSchema.publicPageExecute],
  ['page_anon_execute', result => result.laterSchema.anonPageExecute],
  ['page_service_role_execute', result => result.laterSchema.serviceRolePageExecute],
  ['page_anon_inherited_execute', result => result.laterSchema.anonPageExecute],
  ['workspace_generation_trigger_missing', result =>
    !result.laterSchema.workspaceGenerationTriggers],
  ['workspace_generation_table_missing', result =>
    !result.laterSchema.workspaceGenerationTable],
  ['workspace_generation_function_security_invoker', result =>
    !result.laterSchema.workspaceGenerationFunctions],
  ['page_generation_guard_missing', result =>
    !result.laterSchema.authorizedPageGenerationGuard],
  ['save_function_security_invoker', result => !result.laterSchema.authorizedSaveSecurityDefiner],
  ['save_public_execute', result => result.laterSchema.publicSaveExecute],
  ['save_anon_execute', result => result.laterSchema.anonSaveExecute],
  ['save_authenticated_execute', result => result.laterSchema.authenticatedSaveExecute],
  ['save_anon_inherited_execute', result => result.laterSchema.anonSaveExecute],
  ['save_authenticated_inherited_execute', result =>
    result.laterSchema.authenticatedSaveExecute],
  ['save_service_role_execute_missing', result => !result.laterSchema.serviceRoleSaveExecute],
  ['workspace_master_table_missing', result => !result.laterSchema.workspaceMasterTables],
  ['workspace_master_constraint_missing', result =>
    !result.laterSchema.workspaceMasterConstraints],
  ['workspace_master_state_initializer_missing', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_cascade_trigger_missing', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_cascade_trigger_after', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_cascade_cleanup_incomplete', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_initializer_after_update', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_initializer_statement_level', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_member_delete_guard_missing', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_band_delete_guard_missing', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_member_delete_guard_after', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_delete_guard_misplaced', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_delete_guard_unlocked', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_metadata_initialize_missing', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_member_metadata_protect_missing', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_band_metadata_protect_missing', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_metadata_trigger_disabled', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_metadata_trigger_after_insert', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_state_updated_at_missing', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_relation_identity_trigger_missing', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_metadata_trigger_wrong_table', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_metadata_trigger_wrong_function', result =>
    !result.laterSchema.workspaceMasterMetadataTriggers],
  ['workspace_master_nonlegacy_state', result =>
    !result.laterSchema.workspaceMasterStateInitializer],
  ['workspace_master_generation_trigger_missing', result =>
    !result.laterSchema.workspaceMasterGenerationTriggers],
  ['workspace_master_rls_disabled', result =>
    !result.laterSchema.workspaceMasterRowLevelSecurity],
  ['workspace_master_authenticated_table_write', result =>
    !result.laterSchema.workspaceMasterPrivileges],
  ['workspace_master_authenticated_inherited_write', result =>
    !result.laterSchema.workspaceMasterPrivileges],
  ['workspace_master_read_function_missing', result =>
    !result.laterSchema.workspaceMasterContractFunctions],
  ['workspace_master_mutation_function_missing', result =>
    !result.laterSchema.workspaceMasterContractFunctions],
  ['workspace_master_authenticated_mutation_execute', result =>
    !result.laterSchema.workspaceMasterContractPrivileges],
  ['workspace_master_authenticated_inherited_mutation_execute', result =>
    !result.laterSchema.workspaceMasterContractPrivileges],
  ['workspace_master_anon_read_execute', result =>
    !result.laterSchema.workspaceMasterContractPrivileges],
  ['workspace_master_public_read_execute', result =>
    !result.laterSchema.workspaceMasterContractPrivileges],
  ['workspace_master_backfill_table_missing', result =>
    !result.laterSchema.workspaceMasterBackfillContract],
  ['workspace_master_backfill_authenticated_execute', result =>
    !result.laterSchema.workspaceMasterBackfillContract],
  ['workspace_master_backfill_authenticated_inherited_execute', result =>
    !result.laterSchema.workspaceMasterBackfillContract],
  ['workspace_master_backfill_authenticated_inherited_table_read', result =>
    !result.laterSchema.workspaceMasterBackfillContract],
  ['cloud_event_v2_save_security_invoker', result =>
    !result.laterSchema.cloudEventV2PersistenceContract],
  ['cloud_event_v2_ready_guard_missing', result =>
    !result.laterSchema.cloudEventV2PersistenceContract],
  ['cloud_event_v2_save_authenticated_execute', result =>
    !result.laterSchema.cloudEventV2PersistenceContract],
  ['cloud_event_v2_save_authenticated_inherited_execute', result =>
    !result.laterSchema.cloudEventV2PersistenceContract],
  ['cloud_v2_cutover_inspection_missing', result =>
    !result.laterSchema.cloudV2CutoverInspectionContract],
  ['cloud_v2_cutover_inspection_authenticated_execute', result =>
    !result.laterSchema.cloudV2CutoverInspectionContract],
  ['cloud_v2_cutover_inspection_authenticated_inherited_execute', result =>
    !result.laterSchema.cloudV2CutoverInspectionContract],
  ['cloud_v2_atomic_cutover_missing', result =>
    !result.laterSchema.cloudV2AtomicCutoverContract],
  ['cloud_v2_atomic_cutover_v1_insert_guard_missing_parent_lock', result =>
    !result.laterSchema.cloudV2AtomicCutoverContract],
  ['cloud_v2_atomic_cutover_authenticated_execute', result =>
    !result.laterSchema.cloudV2AtomicCutoverContract],
  ['cloud_v2_atomic_cutover_authenticated_inherited_execute', result =>
    !result.laterSchema.cloudV2AtomicCutoverContract],
  ['live_timetable_stage_rls_disabled', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_stage_select_policy_extra', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_stage_select_policy_uncorrelated', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_anon_live_select', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_entry_select', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_operator_select', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_public_select', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_inherited_select', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_column_select', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_write', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_column_update', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_public_column_update', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_inherited_write', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_inherited_column_update', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_backend_execute_exposed', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_authenticated_inherited_backend_execute', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_serialized_source_authenticated_execute', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_serialized_backend_authenticated_inherited_execute', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_realtime_missing', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_realtime_columns_broadened', result =>
    !result.laterSchema.liveTimetableFoundationContract],
  ['live_timetable_operator_granted_role_nullable', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_operator_epoch_nullable', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_membership_epoch_trigger_missing', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_public_view_default_true', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_operator_discovery_anon_execute', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_legacy_mutation_overload', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_operator_helper_authenticated_execute', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_authorized_helper_authenticated_execute', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_operator_stage_builder_authenticated_execute', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_operator_stage_builder_inherited_execute', result =>
    !result.laterSchema.liveTimetableOperatorUiContract],
  ['live_timetable_public_view_read_missing', result =>
    result.laterSchema.liveTimetablePublicViewManagementContract === false],
  ['live_timetable_public_view_authenticated_execute_missing', result =>
    result.laterSchema.liveTimetablePublicViewManagementContract === false],
  ['live_timetable_public_view_helper_inherited_execute', result =>
    result.laterSchema.liveTimetablePublicViewManagementContract === false],
  ['live_timetable_public_view_progress_service_role_execute', result =>
    result.laterSchema.liveTimetablePublicViewManagementContract === false],
  ['live_timetable_public_view_progress_response_broadened', result =>
    result.laterSchema.liveTimetablePublicViewManagementContract === false],
  ['profiles_missing', result => !result.authWorkspaceChecks.profilesColumns],
  ['profiles_column_missing', result => !result.authWorkspaceChecks.profilesColumns],
  ['profiles_column_type', result => !result.authWorkspaceChecks.profilesColumns],
  ['membership_primary_key_missing', result => !result.authWorkspaceChecks.workspaceMembersPrimaryKey],
  ['membership_role_check_missing', result => !result.authWorkspaceChecks.workspaceMemberRoleCheck],
  ['membership_role_check_broad', result => !result.authWorkspaceChecks.workspaceMemberRoleCheck],
  ['membership_foreign_key_missing', result => !result.authWorkspaceChecks.workspaceMemberWorkspaceForeignKey],
  ['membership_foreign_key_wrong_target', result => !result.authWorkspaceChecks.workspaceMemberWorkspaceForeignKey],
  ['workspace_rls_disabled', result => !result.authWorkspaceChecks.rowLevelSecurity],
  ['workspace_policy_missing', result => !result.authWorkspaceChecks.policies],
  ['workspace_policy_broad', result => !result.authWorkspaceChecks.policies],
  ['workspace_policy_extra', result => !result.authWorkspaceChecks.policies],
  ['updated_at_function_invalid', result => !result.authWorkspaceChecks.updatedAtFunction],
  ['updated_at_trigger_missing', result => !result.authWorkspaceChecks.updatedAtTriggers],
  ['auth_workspace_anon_column_write', result => !result.authWorkspaceChecks.columnPrivileges],
]

const parseArguments = (args) => {
  const parsed = {}
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === '--db-url-env') parsed.dbUrlEnv = args[++index]
    else if (argument === '--confirm-disposable') parsed.confirmDisposable = true
    else throw new Error(`Unknown or incomplete argument: ${argument}`)
  }
  return parsed
}

const inspectScenario = async (databaseUrl, scenario) => {
  const result = await execFileAsync('psql', [
    '--no-psqlrc',
    '--quiet',
    '--no-align',
    '--tuples-only',
    '--set',
    'ON_ERROR_STOP=1',
    '--set',
    `catalog_scenario=${scenario}`,
    '--dbname',
    databaseUrl,
    '--file',
    regressionSqlPath,
  ], {
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  })
  const jsonLine = result.stdout
    .split(/\r?\n/u)
    .map(line => line.trim())
    .find(line => line.startsWith('{'))
  if (!jsonLine) throw new Error(`${scenario}: preflight JSON was not returned`)
  return JSON.parse(jsonLine)
}

export const hasSafeLiveTimetableFoundationBaseline = baseline =>
  baseline?.laterSchema?.liveTimetableFoundationContract === true

export const hasSafeLiveTimetableBaseline = baseline =>
  hasSafeLiveTimetableFoundationBaseline(baseline) &&
  baseline?.laterSchema?.liveTimetableOperatorUiContract === true &&
  baseline?.laterSchema?.liveTimetablePublicViewManagementContract === true

const main = async () => {
  let args
  try {
    args = parseArguments(process.argv.slice(2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid arguments')
    process.exitCode = 2
    return
  }
  const databaseUrl = args.dbUrlEnv ? process.env[args.dbUrlEnv] : undefined
  if (!args.confirmDisposable || !databaseUrl) {
    console.error('A disposable --db-url-env and --confirm-disposable are required.')
    process.exitCode = 2
    return
  }

  try {
    const baseline = await inspectScenario(databaseUrl, 'baseline')
    if (
      !baseline.authWorkspaceReady ||
      !baseline.laterSchema.permissionCatalogReady ||
      !baseline.laterSchema.authorizedDeleteSecurityDefiner ||
      !baseline.laterSchema.deleteFunctionPermissionCatalogReady ||
      !baseline.laterSchema.authenticatedDeleteExecute ||
      baseline.laterSchema.publicDeleteExecute ||
      baseline.laterSchema.anonDeleteExecute ||
      baseline.laterSchema.serviceRoleDeleteExecute ||
      !baseline.laterSchema.authorizedPageSecurityDefiner ||
      !baseline.laterSchema.pageFunctionPermissionCatalogReady ||
      !baseline.laterSchema.authenticatedPageExecute ||
      baseline.laterSchema.publicPageExecute ||
      baseline.laterSchema.anonPageExecute ||
      baseline.laterSchema.serviceRolePageExecute ||
      !baseline.laterSchema.workspaceGenerationTable ||
      !baseline.laterSchema.workspaceGenerationFunctions ||
      !baseline.laterSchema.workspaceGenerationTriggers ||
      !baseline.laterSchema.authorizedPageGenerationGuard ||
      !baseline.laterSchema.authorizedSaveSecurityDefiner ||
      !baseline.laterSchema.saveFunctionPermissionCatalogReady ||
      !baseline.laterSchema.serviceRoleSaveExecute ||
      baseline.laterSchema.publicSaveExecute ||
      baseline.laterSchema.anonSaveExecute ||
      baseline.laterSchema.authenticatedSaveExecute ||
      !baseline.laterSchema.authenticatedSelect ||
      baseline.laterSchema.authenticatedInsert ||
      baseline.laterSchema.authenticatedUpdate ||
      baseline.laterSchema.authenticatedDelete ||
      baseline.laterSchema.authenticatedColumnInsert ||
      baseline.laterSchema.authenticatedColumnUpdate ||
      baseline.laterSchema.anonTableWrite ||
      baseline.laterSchema.anonColumnWrite ||
      baseline.laterSchema.publicTableWrite ||
      baseline.laterSchema.publicColumnWrite ||
      !baseline.laterSchema.workspaceMasterTables ||
      !baseline.laterSchema.workspaceMasterConstraints ||
      !baseline.laterSchema.workspaceMasterStateInitializer ||
      !baseline.laterSchema.workspaceMasterMetadataTriggers ||
      !baseline.laterSchema.workspaceMasterGenerationTriggers ||
      !baseline.laterSchema.workspaceMasterRowLevelSecurity ||
      !baseline.laterSchema.workspaceMasterPrivileges ||
      !baseline.laterSchema.workspaceMasterContractFunctions ||
      !baseline.laterSchema.workspaceMasterContractPrivileges ||
      !baseline.laterSchema.workspaceMasterBackfillContract ||
      !baseline.laterSchema.cloudEventV2PersistenceContract ||
      !baseline.laterSchema.cloudV2CutoverInspectionContract ||
      !baseline.laterSchema.cloudV2AtomicCutoverContract ||
      !hasSafeLiveTimetableBaseline(baseline)
    ) {
      throw new Error('baseline: expected known safe catalog')
    }

    for (const [scenario, detected] of scenarios) {
      const inspection = await inspectScenario(databaseUrl, scenario)
      if (!detected(inspection)) {
        throw new Error(`${scenario}: unsafe catalog mutation was not detected`)
      }
    }
    const restoredBaseline = await inspectScenario(databaseUrl, 'baseline')
    if (!hasSafeLiveTimetableBaseline(restoredBaseline)) {
      throw new Error('baseline: Live Timetable catalog did not recover after rollback')
    }
    console.log(JSON.stringify({ ok: true, scenarios: scenarios.length + 1 }))
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Catalog regression failed')
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
