/**
 * Request schemas shared by the routes (runtime validation) and the OpenAPI document
 * (documentation), so the two cannot drift apart.
 */
import { z } from "zod";
import { zPublicKey, zSigned } from "@saakshi/shared";
import { KYC_MAX_BYTES } from "../pii.ts";

export const zLogin = z.strictObject({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(256),
});

export const zStaffKey = z.strictObject({ publicKey: zPublicKey });

export const zNewMember = z.strictObject({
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

export const zRelatedParty = z.strictObject({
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

/** POST /v1/intents. The sequencer validates the entry fully; this documents the shape. */
export const zIntent = z.strictObject({
  signed: zSigned,
  sig: z.string().describe("base64url Ed25519 signature over 'saakshi/v1/entry\\n' + JCS(signed)"),
});

/** POST /v1/demo/login (DEMO_MODE only). */
export const zDemoLogin = z.strictObject({ persona: z.string().min(1).max(40) });
