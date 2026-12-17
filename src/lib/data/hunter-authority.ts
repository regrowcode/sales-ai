import { createHmac } from "node:crypto";
import { ForbiddenError, UnavailableError } from "./errors";

/** Server-only. The symmetric key must match the private DB key for this
 * stack. The request carries a short-lived, payload-bound MAC, not the key. */
export function signHunterRequest(userId: string | undefined, fields: readonly string[]) {
  if (!userId) throw new ForbiddenError();
  const secret = process.env.HUNTER_RPC_KEY;
  if (!secret || !/^[a-f0-9]{64}$/iu.test(secret)) {
    throw new UnavailableError("autoridad de Hunter no configurada");
  }
  const expires = Math.floor(Date.now() / 1000) + 30;
  const message = ["hunter-v1", Buffer.from(userId).toString("hex"), String(expires), ...fields].join("\n");
  const mac = createHmac("sha256", Buffer.from(secret, "hex")).update(message).digest("hex");
  return { p_expires: expires, p_mac: mac };
}
