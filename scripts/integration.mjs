#!/usr/bin/env node
/**
 * Smoke de integración (REG-47).
 *
 * Levanta el build de producción real de Next.js en loopback (127.0.0.1),
 * verifica GET / → 200 con texto estático y GET /ruta-desconocida → 404,
 * con plazos máximos y limpieza garantizada del proceso.
 *
 * Diagnósticos SANEADOS: stdout/stderr de los hijos (build y servidor) se
 * DESCARTAN en origen; nunca se imprimen, ni en éxito ni en fallo. Solo se
 * reportan literales propios, códigos de salida numéricos y categorías.
 *
 * Uso: pnpm test:integration            (reutiliza el build si existe)
 *      pnpm test:integration --rebuild  (fuerza `next build`)
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

/**
 * Cableado de PRODUCCIÓN de los hijos del smoke (build y servidor): AMBOS
 * canales se descartan EN ORIGEN (stdout/stderr solo servirían de log crudo,
 * ni siquiera con permisos restrictivos) y no se crea fichero alguno. El
 * diagnóstico propio es CERRADO (literales + código de salida). Exportado
 * para su prueba con hijos inocuos usando ESTE cableado exacto.
 */
export function spawnDiscarded(command, args, { detached = false } = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: { ...process.env, NODE_ENV: "production" },
    stdio: ["ignore", "ignore", "ignore"],
    ...(detached ? { detached: true } : {}),
  });
  if (detached) child.unref();
  return child;
}

function runBin(args, { timeoutMs, label }) {
  return new Promise((resolve, reject) => {
    const child = spawnDiscarded(process.execPath, [nextBin, ...args]);
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`${label}: plazo de ${timeoutMs}ms superado`));
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      // Diagnóstico cerrado: nunca el error crudo del hijo.
      reject(new Error(`${label}: no se pudo ejecutar`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${label} terminó con código ${code}`));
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
      try {
        server.kill("SIGTERM");
      } catch {
        // el proceso ya terminó
      }
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-server.pid, "SIGKILL");
      } catch {
        try {
          server.kill("SIGKILL");
        } catch {
          // ya terminó
        }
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
  // Canales del servidor DESCARTADOS en origen: la disponibilidad se acredita
  // con las peticiones HTTP reales, nunca con su salida (ni en fallo).
  const server = spawnDiscarded(
    process.execPath,
    [nextBin, "start", "-H", "127.0.0.1", "-p", String(port)],
    { detached: true },
  );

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
  } finally {
    await shutdown(server);
  }
  return exitCode;
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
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
      // Solo literales controlados propios (fail/runBin); sin salida cruda
      // del hijo ni stack traces.
      clearTimeout(watchdog);
      console.error(`\n[integration] FAIL: ${e?.message ?? e}`);
      process.exit(1);
    });
}
