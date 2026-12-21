export {
  cortezaClient,
  CortezaError,
  type CortezaClient,
  type CortezaModule,
  type CortezaRecord,
} from './corteza.ts';
export { advisoryLock, CrmConflictError, localLock, type Locker } from './lock.ts';
export { fromCorteza, OWNERSHIP_FIELDS, toCorteza, type CrmRecord } from './mapping.ts';
export { recordAggregateId, recordIdOf } from './ids.ts';
export { startProjector, syncEntity, type ProjectionTarget } from './projector.ts';
export { provisionServiceAccount, serviceRules, SERVICE_CLIENT } from './provision.ts';
export { reconcileEntity, type Reconciliation } from './reconcile.ts';
export {
  cortezaCrm,
  type CrmEntity,
  type CrmRepository,
  type ListInput,
  type Ownership,
} from './repository.ts';
export { CORE_MODULES, ensureCrmSchema } from './schema.ts';
export { inScope, scopeQuery, type RecordSeat } from './scope.ts';
export { assignUnits } from './units.ts';
export { clientCredentialsToken, CORTEZA_CLIENT_SECRET } from './token.ts';
