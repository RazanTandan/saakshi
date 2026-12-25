/** @saakshi/api: the Saakshi sequencer and staff API (Spec 03 §5, Spec 05). */
export {
  connectPostgres,
  MIGRATIONS_DIR,
  schema as sequencerSchema,
  type Connection,
  type Db,
} from "./db/index.ts";
export {
  Sequencer,
  SequencerStartupError,
  type Reply,
  type SequencerEvent,
  type SequencerOptions,
} from "./sequencer.ts";
export { DrizzleSequencerStore, type SequencerStore } from "./store.ts";
export {
  httpWitnessClient,
  localWitnessClient,
  type WitnessClient,
  type WitnessReply,
} from "./witness-client.ts";
