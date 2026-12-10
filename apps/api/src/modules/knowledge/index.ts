export { gatewayEmbedder, ingestPendingDocuments, type Embed, type IngestDeps } from './ingest.ts';
export { knowledgeRoutes } from './routes.ts';
export type { KnowledgeFiles, KnowledgeOptions } from './upload.ts';
export {
  chunkContents,
  retrieve,
  visibleChunks,
  type RetrievedChunk,
  type RetrieveOptions,
} from './retrieve.ts';
