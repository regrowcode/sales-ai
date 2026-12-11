#!/usr/bin/env node
/**
 * Smoke de integración (REG-47).
 *
 * Levanta el build de producción real de Next.js en loopback (127.0.0.1),
 * verifica GET / → 200 con texto estático y GET /ruta-desconocida → 404,
 * con plazos máximos y limpieza garantizada del proceso.
 *
 * Uso: pnpm test:integration            (reutiliza el build si existe)
 *      pnpm test:integration --rebuild  (fuerza `next build`)
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = join(root, "node_modules", "next", "dist", "bin", "next");

const BUILD_TIMEOUT_MS = 180_000;
const READY_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
const GLOBAL_DEADLINE_MS = 300_000;

const EXPECTED_TEXT = "Regrowcode Sales AI";

function fail(message) {
  console.error(`\n[integration] FAIL: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

function runBin(args, { timeoutMs, label }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin, ...args], {
      cwd: root,
      env: { ...process.env, NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${label}: plazo de ${timeoutMs}ms superado`));
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ out, err });
      } else {
        reject(
          new Error(
            `${label} terminó con código ${code}\nSTDERR:\n${err}\nSTDOUT:\n${out}`,
          ),
        );
      }
    });
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForReady(server, port) {
  const url = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let lastErr;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) {
      fail(`el servidor terminó prematuramente con código ${server.exitCode}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1_500) });
      if (res.status === 200) return;
      lastErr = new Error(`status ${res.status}`);
    } catch (e) {
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  fail(
    `servidor no listo en ${READY_TIMEOUT_MS}ms. Último error: ${
      lastErr?.message ?? "n/a"
    }`,
  );
}

function shutdown(server) {
  return new Promise((resolve) => {
    if (!server || server.exitCode !== null) {
      resolve();
      return;
    }
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      // el grupo de procesos ya no existe
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-server.pid, "SIGKILL");
      } catch {
        // ya terminó
      }
      resolve();
    }, SHUTDOWN_TIMEOUT_MS);
    server.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function main() {
  const forceRebuild = process.argv.includes("--rebuild");
  const buildId = join(root, ".next", "BUILD_ID");
  if (forceRebuild || !existsSync(buildId)) {
    console.log("[integration] build no detectado; ejecutando `next build`…");
    await runBin(["build"], { timeoutMs: BUILD_TIMEOUT_MS, label: "next build" });
  } else {
    console.log(
      "[integration] build existente (.next/BUILD_ID); usa --rebuild para forzar.",
    );
  }

  const port = await getFreePort();
  console.log(`[integration] iniciando servidor en 127.0.0.1:${port}…`);
  const server = spawn(
    process.execPath,
    [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)],
    {
      cwd: root,
      env: { ...process.env, NODE_ENV: "production" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  let out = "";
  let err = "";
  server.stdout.on("data", (chunk) => (out += chunk));
  server.stderr.on("data", (chunk) => (err += chunk));

  let exitCode = 1;
  try {
    await waitForReady(server, port);

    const home = await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (home.status !== 200) {
      fail(`GET / devolvió ${home.status} (esperado 200)`);
    }
    const body = await home.text();
    if (!body.includes(EXPECTED_TEXT)) {
      fail(`GET / no contiene "${EXPECTED_TEXT}"`);
    }
    console.log(`[integration] GET / → 200 OK (contiene "${EXPECTED_TEXT}")`);

    const missingPath = `/no-such-route-${Date.now()}`;
    const missing = await fetch(`http://127.0.0.1:${port}${missingPath}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (missing.status !== 404) {
      fail(`GET ${missingPath} devolvió ${missing.status} (esperado 404)`);
    }
    console.log(`[integration] GET ${missingPath} → 404 OK`);

    exitCode = 0;
    console.log("[integration] PASS: 200 texto y 404 verificados contra el build real.");
  } catch (e) {
    if (out || err) {
      console.error("[integration] salida del servidor:\nSTDOUT:\n" + out + "\nSTDERR:\n" + err);
    }
    throw e;
  } finally {
    await shutdown(server);
  }
  return exitCode;
}

const watchdog = setTimeout(() => {
  console.error(
    `[integration] FAIL: plazo global de ${GLOBAL_DEADLINE_MS}ms superado`,
  );
  process.exit(124);
}, GLOBAL_DEADLINE_MS);

main()
  .then((code) => {
    clearTimeout(watchdog);
    process.exit(code);
  })
  .catch((e) => {
    clearTimeout(watchdog);
    console.error(`\n[integration] FAIL: ${e?.message ?? e}`);
    if (process.env.DEBUG_INTEGRATION && e?.stack) {
      console.error(e.stack);
    }
    process.exit(1);
  });
