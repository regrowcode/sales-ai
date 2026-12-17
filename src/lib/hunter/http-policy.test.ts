import { describe, expect, it, vi } from "vitest";
import { readBoundedHttp } from "./http-policy";

const url = "https://fixture.demo/start";
type Io = Parameters<typeof readBoundedHttp>[1];
const limits = () => ({ maxRequests: 3, maxRedirects: 2, maxBytes: 4, signal: new AbortController().signal });
const response = () => ({
  status: 200, peerIp: "8.8.8.8",
  body: new ReadableStream<Uint8Array>({ start: (s) => { s.enqueue(Uint8Array.of(1, 2)); s.close(); } }),
});
const io = () => ({ resolve: vi.fn<Io["resolve"]>().mockResolvedValue(["8.8.8.8"]),
  request: vi.fn<Io["request"]>().mockImplementation(async () => response()) });

describe("Hunter HTTP policy with offline doubles", () => {
  it.each([
    "file:///etc/passwd", "ftp://fixture.demo", "https://u:p@fixture.demo", "http://@fixture.demo",
    "http://localhost", "http://anything.local", "http://0x7f000001", "http://2130706433",
    "http://169.254.169.254", "http://[::ffff:127.0.0.1]", "http://[fe80::1]",
    "http://10.0.0.1", "http://172.16.0.1", "http://192.168.1.1", "http://[fd00::1]",
    "http://[64:ff9b::7f00:1]", "http://[2002::7f00:1]", "http://[2001:db8::1]",
    "http://100.64.0.1", "http://168.63.129.16", "http://192.0.2.1",
  ])("rejects nonpublic or ambiguous targets before dispatch: %s", async (target) => {
    const transport = io();
    await expect(readBoundedHttp(target, transport, limits())).rejects.toMatchObject({ code: "UNSAFE_URL" });
    expect(transport.resolve).not.toHaveBeenCalled();
    expect(transport.request).not.toHaveBeenCalled();
  });

  it.each([{ answers: [] }, { answers: ["8.8.8.8", "127.0.0.1"] }, { answers: ["invalid"] }])
    ("fails closed on DNS answer $answers", async ({ answers }) => {
    const transport = io();
    transport.resolve.mockResolvedValue(answers);
    await expect(readBoundedHttp(url, transport, limits())).rejects.toMatchObject({ code: "UNSAFE_URL" });
    expect(transport.request).not.toHaveBeenCalled();
  });

  it("pins the numeric destination, checks peer, and revalidates each relative redirect", async () => {
    const transport = io();
    transport.request.mockResolvedValueOnce({ status: 302, peerIp: "8.8.8.8", location: "/second" });
    transport.resolve.mockResolvedValueOnce(["8.8.8.8"]).mockResolvedValueOnce(["127.0.0.1"]);
    await expect(readBoundedHttp(url, transport, limits())).rejects.toMatchObject({ code: "UNSAFE_URL" });
    expect(transport.resolve).toHaveBeenCalledTimes(2);
    expect(transport.request).toHaveBeenCalledTimes(1);
    expect(transport.request.mock.calls[0][0]).toEqual({
      ip: "8.8.8.8", hostname: "fixture.demo", tls: true, port: 443, path: "/start",
    });

    transport.request.mockResolvedValueOnce({ ...response(), peerIp: "1.1.1.1" });
    await expect(readBoundedHttp(url, transport, limits())).rejects.toMatchObject({ code: "UNSAFE_URL" });
  });

  it("validates redirects before issuing another request, including scheme and literal IP", async () => {
    for (const location of ["file:///etc/passwd", "//169.254.169.254/"]) {
      const transport = io();
      transport.request.mockResolvedValueOnce({ status: 302, peerIp: "8.8.8.8", location });
      await expect(readBoundedHttp(url, transport, limits())).rejects.toMatchObject({ code: "UNSAFE_URL" });
      expect(transport.request).toHaveBeenCalledTimes(1);
    }
  });

  it("permits public DNS, a public IPv6 redirect, and bytes within limit", async () => {
    const transport = io();
    transport.request
      .mockResolvedValueOnce({ status: 307, peerIp: "8.8.8.8", location: "http://[2606:4700::1111]/" })
      .mockResolvedValueOnce({ ...response(), peerIp: "2606:4700:0000:0:0:0:0:1111" });
    expect(Array.from(await readBoundedHttp(url, transport, limits()))).toEqual([1, 2]);
    expect(transport.resolve).toHaveBeenCalledTimes(1);
    expect(transport.request.mock.calls[1][0].ip).toBe("2606:4700::1111");
  });

  it("bounds total requests, redirects and streamed bytes", async () => {
    for (const cutoff of [{ maxRequests: 1 }, { maxRedirects: 0 }]) {
      const transport = io();
      transport.request.mockResolvedValue({ status: 301, peerIp: "8.8.8.8", location: "/loop" });
      await expect(readBoundedHttp(url, transport, { ...limits(), ...cutoff }))
        .rejects.toMatchObject({ code: "REQUEST_LIMIT" });
      expect(transport.request).toHaveBeenCalledTimes(1);
    }
    const transport = io();
    const cancel = vi.fn();
    transport.request.mockResolvedValue({ status: 200, peerIp: "8.8.8.8", body: new ReadableStream({
      start: (s) => { s.enqueue(Uint8Array.of(1, 2, 3)); s.enqueue(Uint8Array.of(4, 5)); }, cancel,
    }) });
    await expect(readBoundedHttp(url, transport, limits())).rejects.toMatchObject({ code: "SIZE_LIMIT" });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(["resolve", "request", "body"] as const)("bounds a stall at %s", async (stage) => {
    const transport = io();
    if (stage === "resolve") transport.resolve.mockImplementation(() => new Promise(() => {}));
    if (stage === "request") transport.request.mockImplementation(() => new Promise(() => {}));
    if (stage === "body") transport.request.mockResolvedValue({ ...response(), body: new ReadableStream() });
    const abort = new AbortController();
    const pending = readBoundedHttp(url, transport, { ...limits(), signal: abort.signal });
    const assertion = expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
    setTimeout(() => abort.abort(), 10);
    await assertion;
  });

  it("times out independently of caller abort and cancels a response delivered late", async () => {
    const transport = io();
    const late = Promise.withResolvers<Awaited<ReturnType<Io["request"]>>>();
    transport.request.mockReturnValue(late.promise);
    const cancel = vi.fn();
    await expect(readBoundedHttp(url, transport, {
      maxRequests: 3, maxRedirects: 2, maxBytes: 4, maxDurationMs: 25,
    }))
      .rejects.toMatchObject({ code: "TIMEOUT" });
    expect(transport.request.mock.calls[0][1].aborted).toBe(true);
    late.resolve({ ...response(), body: new ReadableStream({ cancel }) });
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  });

  it("shares the internal deadline across DNS, redirects and body instead of resetting it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const transport = io();
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      transport.resolve.mockImplementation(async () => { await pause(20); return ["8.8.8.8"]; });
      transport.request.mockImplementationOnce(async () => {
        await pause(15);
        return { status: 302, peerIp: "8.8.8.8", location: "/second" };
      });
      const canceled = vi.fn();
      transport.request.mockResolvedValueOnce({ ...response(), body: new ReadableStream({ cancel: canceled }) });
      const pending = readBoundedHttp(url, transport, { ...limits(), maxDurationMs: 60 });
      const assertion = expect(pending).rejects.toMatchObject({ code: "TIMEOUT" });
      await vi.advanceTimersByTimeAsync(60);
      await assertion;
      expect(transport.resolve).toHaveBeenCalledTimes(2);
      expect(transport.request).toHaveBeenCalledTimes(2);
      expect(canceled).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
