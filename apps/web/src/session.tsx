/**
 * Who is signed in and whether they can sign. Identity comes only from the server session
 * (Spec 01 §1); the signing key comes only from this browser's keystore, and is used only when
 * its public key is the one the ledger holds for this person.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";
import { base64urlnopad } from "@scure/base";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Api, ApiError } from "./lib/api.ts";
import { fetchDemo, type DemoInfo, type DemoLoginReply } from "./lib/demo.ts";
import {
  decryptKey,
  encryptKey,
  generateSecretKey,
  keyStore,
  parseKeyFile,
  PBKDF2_ITERATIONS,
  type StoredKey,
} from "./lib/keystore.ts";
import type { Signer } from "./lib/signer.ts";
import type { NetworkInfo, Staff } from "./lib/types.ts";

export class KeyMismatchError extends Error {
  readonly found: string;
  readonly expected: string;
  constructor(found: string, expected: string) {
    super(`key file is for ${found}, account signs as ${expected}`);
    this.name = "KeyMismatchError";
    this.found = found;
    this.expected = expected;
  }
}

type Phase = "loading" | "signed-out" | "signed-in";

export interface Session {
  api: Api;
  phase: Phase;
  me: Staff | null;
  network: NetworkInfo | null;
  /** The unlocked key, when it matches the person's ACTIVE on-log key. */
  signer: Signer | null;
  /** A key for this person is stored in this browser (possibly still locked). */
  storedKey: StoredKey | null;
  /** The session ended while the app was open (401 after sign-in). */
  expired: boolean;
  /** Increments at every sign-in, so per-sign-in UI state can reset. */
  generation: number;
  login: (username: string, password: string) => Promise<void>;
  /** The public demo's personas and cards; null when this server is not the demo. */
  demo: DemoInfo | null;
  /** Demo only: sign in as a coop persona; its key is held in memory, never stored. */
  demoLogin: (persona: string) => Promise<void>;
  logout: () => Promise<void>;
  unlock: (password: string) => Promise<void>;
  importKey: (fileText: string, password: string) => Promise<void>;
  enrolNewKey: (password: string) => Promise<void>;
  forgetKey: () => Promise<void>;
  refresh: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (s === null) throw new Error("useSession outside <SessionProvider>");
  return s;
}

interface MeReply {
  staff: Staff;
  csrfToken: string;
}

const pub = (secret: Uint8Array) => base64urlnopad.encode(ed25519.getPublicKey(secret));

export function SessionProvider({
  children,
  fetch: fetchImpl,
  kdfIterations = PBKDF2_ITERATIONS,
}: {
  children: ReactNode;
  fetch?: typeof fetch;
  /** Tests lower this; production always uses 600,000. */
  kdfIterations?: number;
}) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [me, setMe] = useState<Staff | null>(null);
  const [network, setNetwork] = useState<NetworkInfo | null>(null);
  const [secret, setSecret] = useState<Uint8Array | null>(null);
  const [storedKey, setStoredKey] = useState<StoredKey | null>(null);
  const [expired, setExpired] = useState(false);
  const [demo, setDemo] = useState<DemoInfo | null>(null);
  const phaseRef = useRef<Phase>("loading");
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const [generation, setGeneration] = useState(0);
  const api = useMemo(
    () => new Api(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
    [fetchImpl],
  );
  useEffect(() => {
    api.setUnauthenticatedHandler(() => {
      if (phaseRef.current === "signed-in") setExpired(true);
      setPhase("signed-out");
      setSecret(null);
    });
  }, [api]);

  /** Loads the stored key and adopts the on-log key id once the ledger has added the key. */
  const syncKey = useCallback(async (staff: Staff): Promise<StoredKey | null> => {
    let record = await keyStore.get(staff.personId);
    if (
      record !== null &&
      staff.keyStatus === "ACTIVE" &&
      record.publicKey === staff.publicKey &&
      record.keyId !== staff.keyId
    ) {
      record = { ...record, keyId: staff.keyId };
      await keyStore.put(record);
    }
    setStoredKey(record);
    return record;
  }, []);

  const adopt = useCallback(
    async (reply: MeReply): Promise<StoredKey | null> => {
      api.setCsrf(reply.csrfToken);
      setMe(reply.staff);
      setNetwork(await api.get<NetworkInfo>("/v1/config"));
      const record = await syncKey(reply.staff);
      setExpired(false);
      setGeneration((g) => g + 1);
      setPhase("signed-in");
      return record;
    },
    [api, syncKey],
  );

  const refresh = useCallback(async () => {
    try {
      const reply = await api.get<MeReply>("/v1/auth/me");
      await adopt(reply);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setPhase("signed-out");
      else throw err;
    }
  }, [api, adopt]);

  useEffect(() => {
    void fetchDemo("", fetchImpl).then(setDemo);
  }, [fetchImpl]);

  // First load: resume an existing session (the cookie survives a page reload).
  useEffect(() => {
    void (async () => {
      try {
        await refresh();
      } catch {
        setPhase("signed-out");
      }
    })();
  }, [refresh]);

  const login = useCallback(
    async (username: string, password: string) => {
      const reply = await api.post<MeReply>("/v1/auth/login", { username, password });
      const record = await adopt(reply);
      // The same password protects the stored key: unlock it straight away when it matches.
      if (record?.publicKey === reply.staff.publicKey) {
        try {
          setSecret(await decryptKey(record, password));
        } catch {
          // a key encrypted with an older password: the unlock screen asks for it
        }
      }
    },
    [api, adopt],
  );

  const demoLogin = useCallback(
    async (persona: string) => {
      const reply = await api.post<DemoLoginReply>("/v1/demo/login", { persona });
      if (reply.staff === undefined || reply.csrfToken === undefined) {
        throw new Error(`${persona} works in ${reply.app}, not in the staff app`);
      }
      await adopt({ staff: reply.staff, csrfToken: reply.csrfToken });
      const file = parseKeyFile(JSON.stringify(reply.keyFile));
      if (pub(file.secretKey) === reply.staff.publicKey) setSecret(file.secretKey);
    },
    [api, adopt],
  );

  const logout = useCallback(async () => {
    try {
      await api.post("/v1/auth/logout");
    } finally {
      api.setCsrf(null);
      setSecret(null);
      setMe(null);
      setPhase("signed-out");
    }
  }, [api]);

  const unlock = useCallback(
    async (password: string) => {
      if (storedKey === null) throw new Error("no stored key");
      setSecret(await decryptKey(storedKey, password));
    },
    [storedKey],
  );

  const importKey = useCallback(
    async (fileText: string, password: string) => {
      if (me === null) throw new Error("not signed in");
      const file = parseKeyFile(fileText);
      if (pub(file.secretKey) !== me.publicKey) {
        throw new KeyMismatchError(file.keyId, me.keyId ?? "-");
      }
      const record = await encryptKey(
        file.secretKey,
        password,
        { personId: me.personId, keyId: me.keyId },
        kdfIterations,
      );
      await keyStore.put(record);
      setStoredKey(record);
      setSecret(file.secretKey);
    },
    [me, kdfIterations],
  );

  const enrolNewKey = useCallback(
    async (password: string) => {
      if (me === null) throw new Error("not signed in");
      const secretKey = generateSecretKey();
      const record = await encryptKey(
        secretKey,
        password,
        { personId: me.personId, keyId: null },
        kdfIterations,
      );
      await api.post("/v1/staff/me/key", { publicKey: record.publicKey });
      await keyStore.put(record);
      await refresh();
    },
    [api, me, kdfIterations, refresh],
  );

  const forgetKey = useCallback(async () => {
    if (me === null) return;
    await keyStore.remove(me.personId);
    setStoredKey(null);
    setSecret(null);
  }, [me]);

  const signer = useMemo<Signer | null>(() => {
    if (secret === null || me?.keyStatus !== "ACTIVE" || me.keyId === null || network === null) {
      return null;
    }
    if (pub(secret) !== me.publicKey) return null;
    return { logId: network.logId, keyId: me.keyId, secretKey: secret };
  }, [secret, me, network]);

  const value = useMemo<Session>(
    () => ({
      api,
      phase,
      me,
      network,
      signer,
      storedKey,
      expired,
      generation,
      login,
      demo,
      demoLogin,
      logout,
      unlock,
      importKey,
      enrolNewKey,
      forgetKey,
      refresh,
    }),
    [
      api,
      phase,
      me,
      network,
      signer,
      storedKey,
      expired,
      generation,
      login,
      demo,
      demoLogin,
      logout,
      unlock,
      importKey,
      enrolNewKey,
      forgetKey,
      refresh,
    ],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
