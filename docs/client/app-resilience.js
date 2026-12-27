/* ============================================================================
 * App Resilience & Security Helpers (Vidéos 11.23.52, 11.19.42, 11.22.18)
 * - escapeHtml / safeUrl (protection XSS & protocoles dangereux)
 * - fetchWithRetry (exponential backoff + jitter + timeout)
 * - createIdempotencyKey (anti-doublon d'écriture)
 * - structuredLog & healthMonitor (observabilité, métriques, alertes légères)
 * ============================================================================ */
(function (root) {
  "use strict";

  const METRICS = {
    requests: 0,
    errors: 0,
    retries: 0,
    lastLatencyMs: 0,
    lastError: null,
    lastOkAt: null,
  };

  function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url, fallback) {
    const fb = fallback || "#";
    if (!url || typeof url !== "string") return fb;
    const trimmed = url.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
    return fb;
  }

  function createIdempotencyKey(prefix) {
    const p = prefix ? String(prefix) + "_" : "";
    if (root.crypto && typeof root.crypto.randomUUID === "function") {
      return p + root.crypto.randomUUID();
    }
    return p + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
  }

  const LOG_RING = [];
  const MAX_LOGS = 80;

  function structuredLog(level, event, details) {
    const entry = {
      ts: new Date().toISOString(),
      level: level || "info",
      event: event || "app_event",
      ...(details || {}),
    };
    LOG_RING.push(entry);
    if (LOG_RING.length > MAX_LOGS) LOG_RING.shift();
    try {
      const fn =
        level === "error"
          ? console.error
          : level === "warn"
            ? console.warn
            : console.info;
      fn("[AppLog]", JSON.stringify(entry));
    } catch {
      /* no-op */
    }
    return entry;
  }

  async function fetchWithRetry(url, options) {
    const opts = options || {};
    const retries = typeof opts.retries === "number" ? opts.retries : 3;
    const timeoutMs = typeof opts.timeoutMs === "number" ? opts.timeoutMs : 12000;
    const fetchOpts = { ...(opts.fetchOptions || {}) };
    let lastError;

    METRICS.requests++;
    for (let attempt = 1; attempt <= retries; attempt++) {
      const started = Date.now();
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        const res = await fetch(url, controller ? { ...fetchOpts, signal: controller.signal } : fetchOpts);
        if (timer) clearTimeout(timer);
        METRICS.lastLatencyMs = Date.now() - started;
        if (res.status === 429 || res.status >= 500) {
          throw new Error("HTTP " + res.status);
        }
        METRICS.lastOkAt = new Date().toISOString();
        return res;
      } catch (err) {
        if (timer) clearTimeout(timer);
        lastError = err;
        if (attempt < retries) {
          METRICS.retries++;
          const wait = Math.pow(2, attempt - 1) * 500 + Math.floor(Math.random() * 250);
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    }

    METRICS.errors++;
    METRICS.lastError = lastError ? String(lastError.message || lastError) : "Erreur réseau";
    structuredLog("error", "fetch_failed", { url, error: METRICS.lastError });
    throw lastError;
  }

  function getHealthSnapshot() {
    return {
      online: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
      metrics: { ...METRICS },
      recentLogs: LOG_RING.slice(-10),
    };
  }

  function installGlobalSecurityGuard() {
    if (root.__appResilienceInstalled) return;
    root.__appResilienceInstalled = true;
    root.addEventListener("online", () => {
      structuredLog("info", "network_online");
      root.dispatchEvent(new CustomEvent("app:health-change", { detail: getHealthSnapshot() }));
    });
    root.addEventListener("offline", () => {
      structuredLog("warn", "network_offline");
      root.dispatchEvent(new CustomEvent("app:health-change", { detail: getHealthSnapshot() }));
    });
    root.addEventListener("unhandledrejection", (ev) => {
      METRICS.errors++;
      METRICS.lastError = ev && ev.reason ? String(ev.reason.message || ev.reason) : "Unhandled rejection";
      structuredLog("error", "unhandled_rejection", { error: METRICS.lastError });
    });
  }

  installGlobalSecurityGuard();

  root.AppResilience = {
    escapeHtml,
    safeUrl,
    createIdempotencyKey,
    structuredLog,
    fetchWithRetry,
    getHealthSnapshot,
  };
})(typeof window !== "undefined" ? window : globalThis);
