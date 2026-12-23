/**
 * Member onboarding and lookup (Spec 05 "Members"). PII stays off the log: the log only ever
 * sees the member's accountRef and the hash of the KYC document.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { base64 } from "@scure/base";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ulid } from "../ids.ts";
import type { MemberRow, MembersStore } from "../members-store.ts";
import {
  decryptText,
  encrypt,
  encryptText,
  KYC_MAX_BYTES,
  kycTypeMatches,
  newCard,
  nidHmac,
  normalizeNid,
  type PiiKeys,
} from "../pii.ts";
import type { Sequencer } from "../sequencer.ts";
import type { StaffRole, StaffStore } from "../staff-store.ts";
import { problem } from "./problem.ts";

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export interface MemberRouteDeps {
  requireStaff: (roles?: StaffRole[]) => Guard;
  members: MembersStore;
  staff: StaffStore;
  pii: PiiKeys;
  sequencer: Sequencer;
  clock: () => number;
}

const zNewMember = z.strictObject({
  fullName: z.string().trim().min(1).max(120),
  fullNameNe: z.string().trim().min(1).max(120).optional(),
  nid: z.string().regex(/^[0-9A-Za-z\- ]{5,30}$/, "5-30 letters, digits, spaces or dashes"),
  phone: z
    .string()
    .regex(/^\+?[0-9\- ]{7,20}$/)
    .optional(),
  address: z.string().trim().min(1).max(200).optional(),
  dob: z.iso.date().optional(),
  kyc: z.strictObject({
    mime: z.enum(["image/jpeg", "image/png", "application/pdf"]),
    dataBase64: z
      .string()
      .min(4)
      .max(Math.ceil((KYC_MAX_BYTES * 4) / 3) + 4),
  }),
});

const zRelatedParty = z.strictObject({
  insiderStaffId: z.string().min(1).max(40),
  relationship: z.enum([
    "SELF",
    "SPOUSE",
    "PARENT",
    "CHILD",
    "SIBLING",
    "BUSINESS_PARTNER",
    "OTHER",
  ]),
});

export function registerMemberRoutes(app: FastifyInstance, deps: MemberRouteDeps): void {
  const { members, pii, sequencer: seq } = deps;

  /** Live status from the log: PENDING until ACCOUNT_OPEN executes. */
  function status(m: MemberRow): string {
    return seq.state.accounts.get(m.accountRef)?.status ?? "PENDING";
  }

  function summary(m: MemberRow) {
    return {
      id: m.id,
      memberNo: m.memberNo,
      fullName: m.fullName,
      fullNameNe: m.fullNameNe,
      accountRef: m.accountRef,
      status: status(m),
    };
  }

  app.post(
    "/v1/members",
    { preHandler: deps.requireStaff(["TELLER", "MANAGER"]), bodyLimit: 4 * 1024 * 1024 },
    async (req, reply) => {
      const auth = req.auth;
      if (auth === null) return problem(reply, 401, "unauthenticated");
      const parsed = zNewMember.safeParse(req.body);
      if (!parsed.success) return problem(reply, 400, "validation", z.prettifyError(parsed.error));
      const m = parsed.data;
      let bytes: Uint8Array;
      try {
        bytes = base64.decode(m.kyc.dataBase64);
      } catch {
        return problem(reply, 400, "validation", "kyc.dataBase64 is not base64");
      }
      if (bytes.length > KYC_MAX_BYTES || !kycTypeMatches(m.kyc.mime, bytes)) {
        return problem(reply, 400, "validation", "KYC file too large or not the declared type");
      }
      const kycDocHash = bytesToHex(sha256(bytes));
      const card = newCard();
      const id = ulid(deps.clock());
      const result = await members.createMember(
        {
          id,
          fullName: m.fullName,
          fullNameNe: m.fullNameNe ?? null,
          nidEnc: encryptText(pii, normalizeNid(m.nid)),
          nidHmac: nidHmac(pii, m.nid),
          phoneEnc: m.phone === undefined ? null : encryptText(pii, m.phone),
          address: m.address ?? null,
          dob: m.dob ?? null,
          kycDocHash,
          accountRef: card.accountRef,
          createdBy: auth.staff.id,
        },
        {
          id: ulid(deps.clock()),
          sha256: kycDocHash,
          mime: m.kyc.mime,
          bytesEnc: encrypt(pii, bytes),
        },
      );
      if ("conflict" in result) {
        return problem(
          reply,
          409,
          "conflict",
          result.conflict === "nid"
            ? "A member with this NID already exists"
            : "Card collision, retry",
        );
      }
      await members.logAccess(auth.staff.id, [id], "create");
      // The card is returned exactly once. Only accountRef is stored.
      return reply.code(201).send({
        memberId: id,
        memberNo: result.memberNo,
        accountRef: card.accountRef,
        kycDocHash,
        status: "PENDING",
        card: { qrPayload: card.qrPayload, fallbackCode: card.fallbackCode },
      });
    },
  );

  app.get(
    "/v1/members",
    { preHandler: deps.requireStaff(["TELLER", "MANAGER", "BOARD"]) },
    async (req, reply) => {
      const auth = req.auth;
      if (auth === null) return problem(reply, 401, "unauthenticated");
      const q = (req.query as Record<string, unknown>)["q"];
      if (typeof q !== "string" || q.trim().length < 2 || q.length > 60) {
        return problem(reply, 400, "validation", "q must be 2-60 characters");
      }
      const rows = await members.search(q.trim(), 50);
      await members.logAccess(
        auth.staff.id,
        rows.map((r) => r.id),
        "search",
      );
      return { items: rows.map(summary), nextCursor: null };
    },
  );

  app.get(
    "/v1/members/:id",
    { preHandler: deps.requireStaff(["TELLER", "MANAGER", "BOARD"]) },
    async (req, reply) => {
      const auth = req.auth;
      if (auth === null) return problem(reply, 401, "unauthenticated");
      const { id } = req.params as { id: string };
      const m = await members.getMember(id);
      if (m === null) return problem(reply, 404, "not-found");
      await members.logAccess(auth.staff.id, [m.id], "view");
      const nid = decryptText(pii, m.nidEnc);
      return {
        ...summary(m),
        nidMasked: `${"*".repeat(Math.max(0, nid.length - 4))}${nid.slice(-4)}`,
        phone: m.phoneEnc === null ? null : decryptText(pii, m.phoneEnc),
        address: m.address,
        dob: m.dob,
        kycDocHash: m.kycDocHash,
        createdAt: m.createdAt.toISOString(),
        relatedParties: await members.listRelatedParties(m.id),
      };
    },
  );

  app.post(
    "/v1/members/:id/related-parties",
    { preHandler: deps.requireStaff(["BOARD", "MANAGER"]) },
    async (req, reply) => {
      const auth = req.auth;
      if (auth === null) return problem(reply, 401, "unauthenticated");
      const parsed = zRelatedParty.safeParse(req.body);
      if (!parsed.success) return problem(reply, 400, "validation", z.prettifyError(parsed.error));
      const { id } = req.params as { id: string };
      const [member, insider] = await Promise.all([
        members.getMember(id),
        deps.staff.getStaff(parsed.data.insiderStaffId),
      ]);
      if (member === null || insider === null) return problem(reply, 404, "not-found");
      await members.addRelatedParty({
        id: ulid(deps.clock()),
        insiderStaffId: insider.id,
        memberId: member.id,
        relationship: parsed.data.relationship,
        declaredBy: auth.staff.id,
      });
      return reply.code(201).send({
        memberId: member.id,
        insiderStaffId: insider.id,
        relationship: parsed.data.relationship,
      });
    },
  );
}
