import { createRequire } from "node:module";
import path from "node:path";

const now = () => new Date().toISOString();

function log(step, message, extra) {
  if (extra === undefined) {
    console.log(`[WEB-ENTRYPOINT] ${now()} [${step}] ${message}`);
    return;
  }
  console.log(`[WEB-ENTRYPOINT] ${now()} [${step}] ${message}`, extra);
}

function fail(message, error) {
  console.error(`[WEB-ENTRYPOINT] ${now()} [ERROR] ${message}`, error ?? "");
  process.exit(1);
}

function summarizeUrl(value) {
  if (!value) return { present: false };

  try {
    const url = new URL(value.includes("://") ? value : `http://${value}`);
    return {
      present: true,
      protocol: url.protocol.replace(":", ""),
      host: url.hostname || undefined,
      port: url.port || undefined,
      pathname: url.pathname || undefined,
    };
  } catch {
    return { present: true, parseable: false };
  }
}

function memorySnapshot() {
  const { rss, heapTotal, heapUsed, external, arrayBuffers } = process.memoryUsage();
  const mb = (value) => Math.round((value / 1024 / 1024) * 10) / 10;
  return {
    rssMb: mb(rss),
    heapTotalMb: mb(heapTotal),
    heapUsedMb: mb(heapUsed),
    externalMb: mb(external),
    arrayBuffersMb: mb(arrayBuffers),
  };
}

log("1/3", "Container startup diagnostics");
log("1/3", "Runtime env", {
  nodeEnv: process.env.NODE_ENV ?? null,
  nodeVersion: process.version,
  port: process.env.PORT ?? null,
  renderServiceName: process.env.RENDER_SERVICE_NAME ?? null,
  renderExternalUrl: process.env.RENDER_EXTERNAL_URL ?? null,
  backendUrl: summarizeUrl(process.env.BACKEND_URL),
  domain: process.env.DOMAIN ?? null,
  nextPublicDomain: process.env.NEXT_PUBLIC_DOMAIN ?? null,
  clerkPublishableKeySet: Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY),
  clerkSecretKeySet: Boolean(process.env.CLERK_SECRET_KEY),
  startupMemory: memorySnapshot(),
});

// React aborts each render's cacheController with an Error (on success too).
// Until an Error's .stack is read, V8 keeps its raw stack frames, and those hold
// the setImmediate objects they ran in. Node leaves immediates that already ran
// linked to their neighbours, which belong to other requests. When clients hang
// up mid-render, this chains one aborted request to the next, and none can be
// freed until normal traffic breaks the chain (see AGENTS.md, December 13).
// Reading .stack once stores it as a string and drops the frames.
// Checked on Node 22.23 and Next 16.5.1. It can go once React clears the abort
// reason or Node unlinks immediates that have run; re-run the aborted-request
// memory test after upgrading either. Only applies when Next is started here.
const originalAbort = AbortController.prototype.abort;
AbortController.prototype.abort = function abort(reason) {
  if (reason !== null && typeof reason === "object") {
    try {
      void reason.stack;
    } catch {
      // A throwing stack getter must not stop the signal from aborting.
    }
  }
  return originalAbort.call(this, reason);
};

log("2/3", "Starting Next.js web server");
// Run Next in this process: an idle supervisor's memory tells us nothing about
// the actual web server, and adds another runtime to the container's RSS.
const heartbeatMs = Number.parseInt(process.env.WEB_MEMORY_LOG_INTERVAL_MS ?? "60000", 10);
if (Number.isFinite(heartbeatMs) && heartbeatMs > 0) {
  setInterval(() => {
    log("2/3", "Memory heartbeat", memorySnapshot());
  }, heartbeatMs).unref();
}

try {
  const require = createRequire(path.join(process.cwd(), "package.json"));
  const { nextStart } = require("next/dist/cli/next-start");
  const port = Number.parseInt(process.env.PORT ?? "3000", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be between 1 and 65535");
  }
  // Next registers its own SIGTERM/SIGINT cleanup handlers.
  await nextStart({ port, hostname: "0.0.0.0" }, process.cwd());
  log("3/3", "Web server ready", memorySnapshot());
} catch (error) {
  fail("Failed to start Next.js", error);
}
