import { BlockList, isIP } from "node:net";

export class HttpPolicyError extends Error {
  constructor(readonly code: "UNSAFE_URL" | "TIMEOUT" | "SIZE_LIMIT" | "REQUEST_LIMIT" | "INVALID_RESPONSE") {
    super(code);
    this.name = "HttpPolicyError";
  }
}

export function parseHttpUrl(raw: string, base?: URL): URL {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048 ||
      /[\p{Cc}\s\\]/u.test(raw) || /^(?:[a-z]+:)?\/\/[^/?#]*@/iu.test(raw)) {
    throw new HttpPolicyError("UNSAFE_URL");
  }
  const url = URL.parse(raw, base);
  if (!url || !["http:", "https:"].includes(url.protocol) ||
      url.username || url.password || url.href.length > 2048) {
    throw new HttpPolicyError("UNSAFE_URL");
  }
  url.hash = "";
  url.hostname = url.hostname.replace(/\.$/, "");
  return url;
}

const nonpublicV4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3], ["168.63.129.16", 32],
] as const) nonpublicV4.addSubnet(address, prefix, "ipv4");

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const specialV6 = new BlockList();
for (const [address, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) specialV6.addSubnet(address, prefix, "ipv6");

function publicAddress(ip: string): string {
  if (isIP(ip) === 4 && !nonpublicV4.check(ip, "ipv4")) return ip;
  if (isIP(ip) === 6 && !ip.includes("%") &&
      globalV6.check(ip, "ipv6") && !specialV6.check(ip, "ipv6")) {
    return new URL(`http://[${ip}]`).hostname.slice(1, -1);
  }
  throw new HttpPolicyError("UNSAFE_URL");
}

/** Abort even if an adapter ignores the signal; late results are discarded. */
export async function beforeAbort<T>(
  signal: AbortSignal, task: () => Promise<T>, discard?: (value: T) => void,
): Promise<T> {
  const timeout = () => new HttpPolicyError("TIMEOUT");
  if (signal.aborted) throw timeout();
  let onAbort: () => void = () => undefined;
  try {
    const abort = new Promise<never>((_, reject) => {
      onAbort = () => reject(timeout());
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const attempted = Promise.resolve().then(() => {
      if (signal.aborted) throw timeout();
      return task();
    }).then((value) => {
      if (signal.aborted) {
        discard?.(value);
        throw timeout();
      }
      return value;
    });
    return await Promise.race([abort, attempted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

interface PinnedTarget {
  /** Only dial this vetted IP. No secondary DNS resolution, proxy or automatic redirects.
   * The hostname is solely for Host, TLS SNI and certificate verification. */
  readonly ip: string;
  readonly hostname: string;
  readonly tls: boolean;
  readonly port: number;
  readonly path: string;
}

interface OfflineHttp {
  resolve(host: string, signal: AbortSignal): Promise<readonly string[]>;
  request(target: PinnedTarget, signal: AbortSignal): Promise<{
    peerIp: string;
    status: number;
    location?: string;
    body?: ReadableStream<Uint8Array>;
  }>;
}

type OfflineResponse = Awaited<ReturnType<OfflineHttp["request"]>>;
const HTTP_DEADLINE_MS = 2_000;

function discardResponse({ body }: OfflineResponse) {
  if (body && !body.locked) void body.cancel().catch(() => undefined);
}

/** REG-49 policy proof. There is deliberately no real DNS/HTTP adapter or
 * runtime wiring. Accepts offline doubles, reads one bounded body, no creds. */
export async function readBoundedHttp(
  initialUrl: string, io: OfflineHttp,
  limits: {
    maxRequests: number; maxRedirects: number; maxBytes: number;
    maxDurationMs?: number; signal?: AbortSignal;
  },
): Promise<Uint8Array> {
  if (![limits.maxRequests, limits.maxRedirects, limits.maxBytes]
    .every((limit) => Number.isSafeInteger(limit) && limit >= 0)) {
    throw new HttpPolicyError("REQUEST_LIMIT");
  }
  const duration = limits.maxDurationMs ?? HTTP_DEADLINE_MS;
  if (!Number.isSafeInteger(duration) || duration <= 0) throw new HttpPolicyError("TIMEOUT");
  const controller = new AbortController();
  const budget = Math.min(duration, HTTP_DEADLINE_MS);
  const deadline = performance.now() + budget;
  const timer = setTimeout(() => controller.abort(), budget);
  const signal = limits.signal ? AbortSignal.any([limits.signal, controller.signal]) : controller.signal;
  const checkClock = () => {
    if (performance.now() >= deadline) controller.abort();
  };
  // One clock for every DNS lookup, dispatch, redirect and body read. Check
  // monotonic time too, so immediately fulfilled reads can't starve the timer.
  const step = <T>(task: () => Promise<T>, discard?: (value: T) => void) => {
    checkClock();
    return beforeAbort(signal, async () => {
      const value = await task();
      checkClock();
      return value;
    }, discard);
  };
  try {
    return await readOfflineHttp(initialUrl, io, limits, signal, step);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function readOfflineHttp(
  initialUrl: string, io: OfflineHttp,
  limits: { maxRequests: number; maxRedirects: number; maxBytes: number },
  signal: AbortSignal,
  step: <T>(task: () => Promise<T>, discard?: (value: T) => void) => Promise<T>,
): Promise<Uint8Array> {
  let url = parseHttpUrl(initialUrl);
  let redirects = 0;
  for (let request = 0; request < limits.maxRequests; request++) {
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const literal = isIP(hostname) !== 0;
    if (!literal && (!hostname.includes(".") ||
      /\.(?:localhost|local|internal|test|invalid|example|onion)$/u.test(hostname) ||
      !hostname.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)))) {
      throw new HttpPolicyError("UNSAFE_URL");
    }
    const answers = literal ? [hostname] : await step(() => io.resolve(hostname, signal));
    if (answers.length === 0 || answers.length > 16) throw new HttpPolicyError("UNSAFE_URL");
    const [ip] = answers.map(publicAddress); // Fail closed on any private answer.
    const tls = url.protocol === "https:";
    const target: PinnedTarget = Object.freeze({
      ip, hostname, tls, port: url.port ? Number(url.port) : tls ? 443 : 80,
      path: url.pathname + url.search,
    });
    const response = await step(() => io.request(target, signal), discardResponse);
    try {
      if (publicAddress(response.peerIp) !== ip) throw new HttpPolicyError("UNSAFE_URL");
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (!response.location) throw new HttpPolicyError("INVALID_RESPONSE");
        if (++redirects > limits.maxRedirects) throw new HttpPolicyError("REQUEST_LIMIT");
        url = parseHttpUrl(response.location, url);
        continue;
      }
      if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
        throw new HttpPolicyError("INVALID_RESPONSE");
      }
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      if (reader) {
        try {
          for (;;) {
            const chunk = await step(() => reader.read());
            if (chunk.done) break;
            if (chunk.value.byteLength === 0) continue;
            bytes += chunk.value.byteLength;
            if (bytes > limits.maxBytes) throw new HttpPolicyError("SIZE_LIMIT");
            chunks.push(chunk.value);
          }
        } finally {
          void reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      }
      return await step(async () => Buffer.concat(chunks, bytes));
    } finally {
      discardResponse(response);
    }
  }
  throw new HttpPolicyError("REQUEST_LIMIT");
}
