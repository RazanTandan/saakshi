/** @saakshi/witness: validate, cosign and replicate the Saakshi log (Spec 03). */
export { accountsTouched, proposalAccounts } from "./accounts.ts";
export { buildWitnessApp } from "./app.ts";
export {
  connectPostgres,
  MIGRATIONS_DIR,
  schema as witnessSchema,
  type Connection,
  type Db,
} from "./db/index.ts";
export { witnessPlugin, type WitnessPluginOptions } from "./plugin.ts";
export { DrizzleStore, type Store } from "./store.ts";
export {
  MAX_BATCH,
  StartupError,
  Witness,
  type Reply,
  type WitnessOptions,
  type WitnessStatus,
} from "./witness.ts";
