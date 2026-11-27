export {
  cortezaClient,
  CortezaError,
  type CortezaClient,
  type CortezaModule,
  type CortezaRecord,
} from './corteza.ts';
export { fromCorteza, OWNERSHIP_FIELDS, toCorteza, type CrmRecord } from './mapping.ts';
export { startProjector, syncEntity } from './projector.ts';
export { cortezaCrm, type CrmEntity, type CrmRepository, type Ownership } from './repository.ts';
export { CORE_MODULES, ensureCrmSchema } from './schema.ts';
export { inScope, scopeQuery } from './scope.ts';
