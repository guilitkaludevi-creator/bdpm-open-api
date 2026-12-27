/* ============================================================================
 * Glassy Sidebar V10 — Runtime Controller (Vidéos 11.20.08 & 11.19.12)
 * - Mode pilule flottante réduite <-> mode étendu fluide
 * - Palette de recherche rapide Cmd+K / Ctrl+K
 * - Bouton BDPM intégré si enableBdpm: true
 * - Pastille santé réseau / sécurité / synchro
 * ============================================================================ */
(function (root) {
  "use strict";

  function esc(val) {
    if (root.AppResilience && root.AppResilience.escapeHtml) {
      return root.AppResilience.escapeHtml(val);
    }
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function init(config) {
    if (typeof document === "undefined") return null;
    if (document.getElementById("gs-sidebar-root")) return null;

    const cfg = config || {};
    const title = cfg.title || document.title.split("—")[0].trim().slice(0, 26) || "Workspace";
    const subtitle = cfg.subtitle || "Protégé · Synchro";
    const initials = (cfg.initials || title.slice(0, 2)).toUpperCase();
    const expandedDefault = Boolean(cfg.expanded);
    const items = Array.isArray(cfg.items) ? cfg.items.slice() : [];

    if (cfg.enableBdpm && root.BDPMClient) {
      items.unshift({
        id: "bdpm",
        icon: "💊",
        label: "BDPM Médicaments",
        accent: true,
        onClick: () => root.BDPMClient.openBdpmModal(),
      });
    }

    const shell = document.createElement("aside");
    shell.id = "gs-sidebar-root";
    shell.className = "gs-shell" + (expandedDefault ? " is-expanded" : "");
    shell.setAttribute("aria-label", "Navigation rapide Glassy Sidebar");
    shell.setAttribute("data-theme", cfg.theme || "auto");

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "gs-toggle";
    toggleBtn.setAttribute("aria-label", expandedDefault ? "Réduire le menu" : "Déplier le menu");
    toggleBtn.setAttribute("aria-expanded", String(expandedDefault));
    toggleBtn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>`;

    const inner = document.createElement("div");
    inner.className = "gs-inner";

    inner.innerHTML = `
      <div class="gs-brand">
        <span class="gs-logo" aria-hidden="true">${esc(initials)}</span>
        <div class="gs-label">
          <div class="gs-brand-title">${esc(title)}</div>
          <div class="gs-brand-sub">${esc(subtitle)}</div>
        </div>
      </div>
      <button type="button" class="gs-search" data-role="cmd" aria-label="Recherche rapide (Ctrl+K)">
        <span class="gs-icon" aria-hidden="true">⌕</span>
        <span class="gs-label">Rechercher…</span>
        <span class="gs-label" style="flex:0 0 auto"><span class="gs-kbd">⌘K</span></span>
      </button>
      <nav class="gs-nav" aria-label="Raccourcis"></nav>
      <div class="gs-status" data-role="status">
        <span class="gs-dot" data-role="dot"></span>
        <div class="gs-label">
          <div style="font-weight:700;color:var(--gs-text)" data-role="status-title">En ligne · Sécurisé</div>
          <div data-role="status-sub">CSP &amp; retry actifs</div>
        </div>
      </div>
    `;

    const nav = inner.querySelector(".gs-nav");
    items.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "gs-item" + (item.accent ? " is-accent" : "");
      btn.title = item.label;
      btn.innerHTML = `<span class="gs-icon" aria-hidden="true">${esc(item.icon || "•")}</span><span class="gs-label">${esc(item.label)}</span>`;
      btn.addEventListener("click", () => {
        if (typeof item.onClick === "function") {
          item.onClick();
        } else if (item.selector) {
          const el = document.querySelector(item.selector);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
            if (item.clickTarget) el.click();
          }
        } else if (item.href) {
          window.open(item.href, item.external ? "_blank" : "_self", "noopener,noreferrer");
        }
      });
      nav.appendChild(btn);
    });

    shell.appendChild(toggleBtn);
    shell.appendChild(inner);
    document.body.appendChild(shell);

    function setExpanded(next) {
      shell.classList.toggle("is-expanded", next);
      toggleBtn.setAttribute("aria-expanded", String(next));
      toggleBtn.setAttribute("aria-label", next ? "Réduire le menu" : "Déplier le menu");
    }

    toggleBtn.addEventListener("click", () => setExpanded(!shell.classList.contains("is-expanded")));

    function openCommandPalette() {
      const existing = document.getElementById("gs-cmd-backdrop");
      if (existing) {
        existing.remove();
        return;
      }
      const bd = document.createElement("div");
      bd.id = "gs-cmd-backdrop";
      bd.className = "gs-cmd-backdrop";
      bd.innerHTML = `
        <div class="gs-cmd-panel" role="dialog" aria-modal="true" aria-label="Palette de commandes">
          <input type="search" class="gs-cmd-input" placeholder="Aller à une section, rechercher un médicament BDPM…" />
          <div class="gs-cmd-list"></div>
        </div>
      `;
      const input = bd.querySelector("input");
      const list = bd.querySelector(".gs-cmd-list");

      function renderOptions(q) {
        const query = String(q || "").toLowerCase().trim();
        const filtered = items.filter((it) => !query || it.label.toLowerCase().includes(query));
        list.innerHTML = "";
        filtered.forEach((it) => {
          const opt = document.createElement("button");
          opt.type = "button";
          opt.className = "gs-cmd-opt";
          opt.innerHTML = `<span>${esc(it.icon || "•")}</span><span>${esc(it.label)}</span>`;
          opt.addEventListener("click", () => {
            bd.remove();
            if (typeof it.onClick === "function") it.onClick();
            else if (it.selector) {
              const el = document.querySelector(it.selector);
              if (el) {
                el.scrollIntoView({ behavior: "smooth", block: "start" });
                if (it.clickTarget) el.click();
              }
            } else if (it.href) {
              window.open(it.href, it.external ? "_blank" : "_self", "noopener,noreferrer");
            }
          });
          list.appendChild(opt);
        });
        if (cfg.enableBdpm && root.BDPMClient && query.length >= 2) {
          const medOpt = document.createElement("button");
          medOpt.type = "button";
          medOpt.className = "gs-cmd-opt";
          medOpt.innerHTML = `<span>💊</span><span>Rechercher « ${esc(q)} » dans la BDPM</span>`;
          medOpt.addEventListener("click", () => {
            bd.remove();
            root.BDPMClient.openBdpmModal({ initialQuery: q });
          });
          list.appendChild(medOpt);
        }
      }

      input.addEventListener("input", () => renderOptions(input.value));
      bd.addEventListener("click", (e) => {
        if (e.target === bd) bd.remove();
      });
      renderOptions("");
      document.body.appendChild(bd);
      setTimeout(() => input.focus(), 20);
    }

    inner.querySelector('[data-role="cmd"]').addEventListener("click", openCommandPalette);

    document.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openCommandPalette();
      } else if (e.key === "Escape") {
        const bd = document.getElementById("gs-cmd-backdrop");
        if (bd) bd.remove();
      }
    });

    const dot = inner.querySelector('[data-role="dot"]');
    const statusTitle = inner.querySelector('[data-role="status-title"]');
    const statusSub = inner.querySelector('[data-role="status-sub"]');

    function refreshStatus() {
      const online = navigator.onLine !== false;
      dot.classList.toggle("warn", !online);
      statusTitle.textContent = online ? "En ligne · Sécurisé" : "Mode hors ligne";
      if (cfg.enableBdpm && root.BDPMClient && online) {
        root.BDPMClient.getHealth()
          .then((h) => {
            const dt = h.lastSyncAt ? new Date(h.lastSyncAt).toLocaleDateString("fr-FR") : "n/c";
            statusSub.textContent = `BDPM ${dt}`;
            if (h.status !== "ok") dot.classList.add("warn");
          })
          .catch(() => {
            statusSub.textContent = "BDPM indisponible";
          });
      }
    }

    refreshStatus();
    root.addEventListener("app:health-change", refreshStatus);

    return { shell, setExpanded, openCommandPalette };
  }

  root.GlassySidebar = { init };
})(typeof window !== "undefined" ? window : globalThis);
