/**
 * A separated Saakshi network inside the Playwright worker: 3 witnesses and the sequencer, each
 * on its own port as in a real deployment, serving the built staff app (sequencer) and the
 * portal and oversight app (each witness). Used by the M6 and M7 specs.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "@playwright/test";
import { generateLocalNetwork, WITNESSES } from "@saakshi/api/local-network";
import { start, type Running } from "@saakshi/api/runtime";
import type { PolicyJson } from "@saakshi/shared";
import type { Locale } from "../src/lib/money.ts";
import { Staff } from "./staff.ts";

const host = "127.0.0.1";
const web = fileURLToPath(new URL("..", import.meta.url));

export class SeparatedNetwork {
  readonly sequencerUrl: string;
  readonly witnessUrls: Record<(typeof WITNESSES)[number], string>;
  readonly staff: { username: string; password: string }[];
  readonly keyFiles: Record<string, string>;
  /** Each witness's operator token: its oversight app asks for it. */
  readonly operatorTokens: Record<(typeof WITNESSES)[number], string>;
  private sequencer: Running | undefined;
  private readonly witnesses: Running[];
  private readonly dir: string;

  private constructor(fields: {
    sequencerUrl: string;
    witnessUrls: Record<(typeof WITNESSES)[number], string>;
    staff: { username: string; password: string }[];
    keyFiles: Record<string, string>;
    operatorTokens: Record<(typeof WITNESSES)[number], string>;
    sequencer: Running;
    witnesses: Running[];
    dir: string;
  }) {
    this.sequencerUrl = fields.sequencerUrl;
    this.witnessUrls = fields.witnessUrls;
    this.staff = fields.staff;
    this.keyFiles = fields.keyFiles;
    this.operatorTokens = fields.operatorTokens;
    this.sequencer = fields.sequencer;
    this.witnesses = fields.witnesses;
    this.dir = fields.dir;
  }

  /** Witnesses on `basePort + 1..3`, the sequencer on `basePort + 4`. */
  static async start(basePort: number, policy?: PolicyJson): Promise<SeparatedNetwork> {
    const witnessPort = (i: number) => basePort + 1 + i;
    const sequencerPort = basePort + 4;
    const sequencerUrl = `http://${host}:${String(sequencerPort)}`;
    const witnessUrls = Object.fromEntries(
      WITNESSES.map((id, i) => [id, `http://${host}:${String(witnessPort(i))}`]),
    ) as Record<(typeof WITNESSES)[number], string>;
    const net = generateLocalNetwork({
      mode: "compose",
      origin: sequencerUrl,
      witnessUrls,
      ...(policy === undefined ? {} : { policy }),
    });
    const dir = mkdtempSync(join(tmpdir(), "saakshi-e2e-net-"));
    const keyFiles: Record<string, string> = {};
    for (const [path, value] of Object.entries(net.files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), JSON.stringify(value));
      const m = /^\.local\/keys\/(.+)\.json$/.exec(path);
      if (m?.[1] !== undefined) keyFiles[m[1]] = JSON.stringify(value);
    }
    const env: Record<string, string> = {
      NETWORK_CONFIG: join(dir, "config/network.json"),
      SECRETS_FILE: join(dir, ".local/secrets.json"),
      GENESIS_FILE: join(dir, ".local/genesis.json"),
      STAFF_FILE: join(dir, ".local/staff.json"),
      LOG_LEVEL: "silent",
      BATCH_INTERVAL_MS: "50",
      GOSSIP_INTERVAL_MS: "3600000",
      SECURE_COOKIES: "false",
      LOGIN_LIMIT_PER_IP: "10000",
      WITNESS_READ_LIMIT_PER_IP: "100000",
      INTENT_LIMIT_PER_KEY: "10000",
      WEB_ROOT: join(web, "dist"),
      PORTAL_ROOT: join(web, "dist-portal"),
    };
    const witnesses: Running[] = [];
    for (const [i, id] of WITNESSES.entries()) {
      const w = await start({
        ...env,
        MODE: "witness",
        WITNESS_ID: id,
        DATABASE_URL: "pglite:memory",
      });
      witnesses.push(w);
      await w.app.listen({ port: witnessPort(i), host });
    }
    const sequencer = await start({
      ...env,
      MODE: "sequencer",
      DATABASE_URL_COOP: "pglite:memory",
    });
    await sequencer.app.listen({ port: sequencerPort, host });
    return new SeparatedNetwork({
      sequencerUrl,
      witnessUrls,
      staff: net.staff,
      keyFiles,
      operatorTokens: (
        net.files[".local/secrets.json"] as {
          witnessOperatorTokens: Record<(typeof WITNESSES)[number], string>;
        }
      ).witnessOperatorTokens,
      sequencer,
      witnesses,
      dir,
    });
  }

  passwordOf(username: string): string {
    const p = this.staff.find((s) => s.username === username)?.password;
    if (p === undefined) throw new Error(`no staff ${username}`);
    return p;
  }

  keyFileOf(personId: string): string {
    const k = this.keyFiles[personId];
    if (k === undefined) throw new Error(`no key file for ${personId}`);
    return k;
  }

  /** Signs a coop staff member in to the staff app served by the sequencer. */
  signIn(browser: Browser, username: string, locale: Locale = "en"): Promise<Staff> {
    return Staff.signIn(browser, username, locale, {
      baseURL: this.sequencerUrl,
      password: this.passwordOf(username),
      keyFile: this.keyFileOf(username),
    });
  }

  /** Stops the sequencer (and the coop API with it). */
  async stopSequencer(): Promise<void> {
    await this.sequencer?.close();
    this.sequencer = undefined;
  }

  async close(): Promise<void> {
    await this.stopSequencer();
    for (const w of this.witnesses) await w.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}
