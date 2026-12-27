/* ============================================================================
 * BDPMClient — Client API REST/JSON résilient pour la Base de Données Publique
 * des Médicaments (BDPM — Licence Ouverte 2.0 / Etalab, sans altération).
 * Source : https://guilitkaludevi-creator.github.io/bdpm-open-api/
 * ============================================================================ */
(function (root) {
  "use strict";

  const DEFAULT_BASE_URL = "https://guilitkaludevi-creator.github.io/bdpm-open-api";
  const CACHE_KEY_PREFIX = "bdpm_v1_";
  const LICENSE_TEXT =
    "Source : Base de Données Publique des Médicaments (BDPM) — ANSM / HAS / UNCAM — data.gouv.fr · Licence Ouverte 2.0 (Etalab) — données officielles non altérées. Outil d'information documentaire : ne constitue ni un LAP (aide à la prescription), ni un LAD (aide à la dispensation), ni un dispositif médical.";
  const LICENSE_URL = "https://www.etalab.gouv.fr/licence-ouverte-open-licence/";
  const EMPTY_VALUE = "Non renseigné dans la BDPM";

  let indexPromise = null;
  let metaPromise = null;
  let healthPromise = null;
  const cisShardCache = new Map();
  const cipShardCache = new Map();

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

  function safeUrl(url) {
    if (root.AppResilience && root.AppResilience.safeUrl) {
      return root.AppResilience.safeUrl(url, "#");
    }
    return /^https?:\/\//i.test(String(url || "").trim()) ? String(url).trim() : "#";
  }

  function normalizeText(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
  }

  async function fetchJson(url) {
    const fn =
      root.AppResilience && root.AppResilience.fetchWithRetry
        ? (u) => root.AppResilience.fetchWithRetry(u, { retries: 3, timeoutMs: 15000 })
        : (u) => fetch(u);
    const resp = await fn(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} sur ${url}`);
    return resp.json();
  }

  function createClient(baseUrl) {
    const apiBase = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");

    async function getMeta() {
      if (!metaPromise) {
        metaPromise = fetchJson(`${apiBase}/meta.json`).catch((err) => {
          metaPromise = null;
          throw err;
        });
      }
      return metaPromise;
    }

    async function getHealth() {
      if (!healthPromise) {
        healthPromise = fetchJson(`${apiBase}/health.json?t=${Math.floor(Date.now() / 60000)}`).catch((err) => {
          healthPromise = null;
          throw err;
        });
      }
      return healthPromise;
    }

    async function getSearchIndex() {
      if (indexPromise) return indexPromise;
      indexPromise = (async () => {
        // Cache sessionStorage léger si disponible
        try {
          const cached = sessionStorage.getItem(CACHE_KEY_PREFIX + "idx");
          if (cached) {
            const parsed = JSON.parse(cached);
            if (parsed && Array.isArray(parsed.data) && Date.now() - parsed.ts < 6 * 3600 * 1000) {
              return parsed.data;
            }
          }
        } catch {
          /* ignore quota / storage errors */
        }
        const raw = await fetchJson(`${apiBase}/search-index.json`);
        const enriched = raw.map((row) => ({
          cis: row[0],
          denomination: row[1],
          forme: row[2],
          commercialisee: row[3] === 1,
          substances: row[4] || "",
          cip13List: row[5] || "",
          generiqueGroupId: row[6] || "",
          hasImportantInfo: row[7] === 1,
          _norm: normalizeText(`${row[0]} ${row[1]} ${row[4]} ${row[5]}`),
        }));
        try {
          sessionStorage.setItem(
            CACHE_KEY_PREFIX + "idx",
            JSON.stringify({ ts: Date.now(), data: enriched })
          );
        } catch {
          /* ignore storage quota */
        }
        return enriched;
      })().catch((err) => {
        indexPromise = null;
        throw err;
      });
      return indexPromise;
    }

    async function getByCis(cis) {
      const cleanCis = String(cis || "").replace(/\D/g, "");
      if (cleanCis.length < 7) return null;
      const prefix = cleanCis.slice(-2);
      if (!cisShardCache.has(prefix)) {
        cisShardCache.set(
          prefix,
          fetchJson(`${apiBase}/by-cis/${prefix}.json`).catch((err) => {
            cisShardCache.delete(prefix);
            throw err;
          })
        );
      }
      const shard = await cisShardCache.get(prefix);
      return shard[cleanCis] || null;
    }

    async function getByCip(cip) {
      const cleanCip = String(cip || "").replace(/\D/g, "");
      if (cleanCip.length !== 7 && cleanCip.length !== 13) return null;
      const prefix = cleanCip.slice(-2);
      if (!cipShardCache.has(prefix)) {
        cipShardCache.set(
          prefix,
          fetchJson(`${apiBase}/by-cip/${prefix}.json`).catch((err) => {
            cipShardCache.delete(prefix);
            throw err;
          })
        );
      }
      const shard = await cipShardCache.get(prefix);
      const cis = shard[cleanCip];
      return cis ? getByCis(cis) : null;
    }

    async function search(query, options) {
      const opts = options || {};
      const limit = opts.limit || 25;
      const q = normalizeText(query);
      if (!q || q.length < 2) return [];

      // Accès direct rapide par CIP exact
      const digits = String(query || "").replace(/\s+/g, "");
      if (/^\d{13}$/.test(digits) || /^\d{7}$/.test(digits)) {
        try {
          const item = await getByCip(digits);
          if (item) {
            return [
              {
                cis: item.cis,
                denomination: item.denomination,
                forme: item.forme,
                commercialisee: item.commercialisation === "Commercialisée",
                substances: (item.compositions || [])
                  .filter((c) => c.nature === "SA")
                  .map((c) => c.substance)
                  .slice(0, 4)
                  .join(", "),
                cip13List: (item.presentations || []).map((p) => p.cip13).join(" "),
                generiqueGroupId: item.generiqueGroup ? item.generiqueGroup.id : "",
                hasImportantInfo: (item.infosImportantes || []).length > 0,
              },
            ];
          }
        } catch {
          /* fallback sur l'index */
        }
      }

      const idx = await getSearchIndex();
      const tokens = q.split(/\s+/).filter(Boolean);
      const hits = [];
      for (let i = 0; i < idx.length; i++) {
        const entry = idx[i];
        if (opts.onlyCommercialized && !entry.commercialisee) continue;
        if (opts.onlyGenerics && !entry.generiqueGroupId) continue;
        let ok = true;
        for (let t = 0; t < tokens.length; t++) {
          if (!entry._norm.includes(tokens[t])) {
            ok = false;
            break;
          }
        }
        if (ok) {
          hits.push(entry);
          if (hits.length >= limit * 4) break;
        }
      }

      // Prioriser les correspondances exactes / début de chaîne
      hits.sort((a, b) => {
        const aStarts = normalizeText(a.denomination).startsWith(q) ? 0 : 1;
        const bStarts = normalizeText(b.denomination).startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        if (a.commercialisee !== b.commercialisee) return a.commercialisee ? -1 : 1;
        return a.denomination.localeCompare(b.denomination, "fr");
      });

      return hits.slice(0, limit);
    }

    function injectStyles() {
      if (document.getElementById("bdpm-widget-styles")) return;
      const st = document.createElement("style");
      st.id = "bdpm-widget-styles";
      st.textContent = `
        .bdpm-root{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0f172a;display:flex;flex-direction:column;gap:12px}
        .bdpm-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:12px 14px;border-radius:16px;background:rgba(241,245,249,.86);border:1px solid rgba(15,23,42,.08)}
        .bdpm-title{font-weight:700;font-size:15px;letter-spacing:-.01em;margin:0}
        .bdpm-sync{font-size:11px;font-weight:600;color:#047857;background:rgba(16,185,129,.12);padding:4px 9px;border-radius:999px;white-space:nowrap}
        .bdpm-sync.degraded{color:#b45309;background:rgba(245,158,11,.15)}
        .bdpm-search-row{display:flex;gap:8px;flex-wrap:wrap}
        .bdpm-input{flex:1;min-width:200px;padding:10px 13px;border-radius:12px;border:1px solid rgba(15,23,42,.16);background:#fff;color:#0f172a;font-size:14px;outline:none}
        .bdpm-input:focus{border-color:#0284c7;box-shadow:0 0 0 3px rgba(2,132,199,.16)}
        .bdpm-btn{padding:9px 14px;border-radius:12px;border:none;background:#0284c7;color:#fff;font-size:13px;font-weight:600;cursor:pointer;transition:transform .12s ease,opacity .15s ease}
        .bdpm-btn:hover{opacity:.92}
        .bdpm-btn:active{transform:scale(.98)}
        .bdpm-btn-ghost{background:rgba(15,23,42,.06);color:#0f172a}
        .bdpm-filters{display:flex;gap:14px;flex-wrap:wrap;font-size:12px;color:#334155}
        .bdpm-filters label{display:flex;align-items:center;gap:6px;cursor:pointer}
        .bdpm-layout{display:grid;grid-template-columns:1fr;gap:12px}
        @media(min-width:860px){.bdpm-layout{grid-template-columns:minmax(260px,1fr) minmax(340px,1.25fr)}}
        .bdpm-list{display:flex;flex-direction:column;gap:7px;max-height:460px;overflow:auto;padding-right:2px}
        .bdpm-item{text-align:left;padding:10px 12px;border-radius:13px;border:1px solid rgba(15,23,42,.09);background:#fff;cursor:pointer;transition:border-color .15s ease,transform .12s ease}
        .bdpm-item:hover,.bdpm-item.active{border-color:#0284c7;background:#f0f9ff}
        .bdpm-item-name{font-size:13px;font-weight:700;color:#0f172a}
        .bdpm-item-sub{font-size:11.5px;color:#475569;margin-top:3px;display:flex;gap:6px;flex-wrap:wrap;align-items:center}
        .bdpm-badge{font-size:10.5px;padding:2px 7px;border-radius:999px;font-weight:600;background:#e2e8f0;color:#334155}
        .bdpm-badge.ok{background:rgba(16,185,129,.14);color:#047857}
        .bdpm-badge.warn{background:rgba(245,158,11,.18);color:#b45309}
        .bdpm-badge.gen{background:rgba(14,165,233,.15);color:#0369a1}
        .bdpm-detail{border:1px solid rgba(15,23,42,.09);border-radius:16px;background:#fff;padding:14px;max-height:460px;overflow:auto;font-size:13px}
        .bdpm-detail h4{margin:0 0 6px;font-size:15px;color:#0f172a}
        .bdpm-detail h5{margin:12px 0 6px;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#475569}
        .bdpm-kv{display:grid;grid-template-columns:125px 1fr;gap:4px 10px;font-size:12.5px}
        .bdpm-kv dt{color:#64748b;font-weight:600}
        .bdpm-kv dd{margin:0;color:#0f172a}
        .bdpm-links{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}
        .bdpm-link{display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:10px;background:#0f172a;color:#fff;text-decoration:none;font-size:12px;font-weight:600}
        .bdpm-link.alt{background:#e0f2fe;color:#0369a1}
        .bdpm-alert{padding:8px 10px;border-radius:10px;background:rgba(245,158,11,.14);border:1px solid rgba(245,158,11,.35);color:#92400e;font-size:12px;margin-bottom:6px}
        .bdpm-table{width:100%;border-collapse:collapse;font-size:12px}
        .bdpm-table th,.bdpm-table td{padding:6px 6px;border-bottom:1px solid #e2e8f0;text-align:left;vertical-align:top}
        .bdpm-gen-btn{display:inline-block;margin:2px 4px 2px 0;padding:4px 8px;border-radius:8px;border:1px solid #bae6fd;background:#f0f9ff;color:#0369a1;font-size:11.5px;cursor:pointer}
        .bdpm-license{font-size:11px;color:#475569;background:rgba(241,245,249,.75);border:1px solid rgba(15,23,42,.07);border-radius:12px;padding:8px 11px;line-height:1.4}
        .bdpm-license a{color:#0369a1;font-weight:600}
        .bdpm-modal-backdrop{position:fixed;inset:0;z-index:99990;background:rgba(15,23,42,.45);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:16px}
        .bdpm-modal-card{width:min(960px,100%);max-height:92vh;overflow:auto;background:rgba(255,255,255,.97);border:1px solid rgba(255,255,255,.6);border-radius:22px;box-shadow:0 24px 60px rgba(15,23,42,.28);padding:16px}
      `;
      document.head.appendChild(st);
    }

    function renderDetail(detailEl, med, opts) {
      if (!med) {
        detailEl.innerHTML = `<p style="color:#64748b;margin:0">Sélectionnez un médicament pour afficher sa fiche officielle (CIP, composition, génériques, alertes ANSM, RCP &amp; Notice).</p>`;
        return;
      }
      const infosHtml = (med.infosImportantes || [])
        .map(
          (i) =>
            `<div class="bdpm-alert"><strong>Alerte ANSM (${esc(i.dateDebut || "n/c")}${i.dateFin ? " → " + esc(i.dateFin) : ""}) :</strong> ${esc(i.message)}</div>`
        )
        .join("");

      const presRows = (med.presentations || [])
        .map(
          (p) => `<tr>
            <td><code>${esc(p.cip13 || p.cip7 || EMPTY_VALUE)}</code></td>
            <td>${esc(p.libelle || EMPTY_VALUE)}</td>
            <td>${esc(p.prixHonoraires || p.prixHorsHonoraires || "—")} €</td>
            <td>${esc(p.tauxRemboursement || "—")}</td>
          </tr>`
        )
        .join("");

      const compoHtml = (med.compositions || [])
        .map((c) => `<li><strong>${esc(c.substance)}</strong> (${esc(c.nature)}) — ${esc(c.dosage || EMPTY_VALUE)} ${c.referenceDosage ? "/ " + esc(c.referenceDosage) : ""}</li>`)
        .join("");

      const genHtml =
        med.generiqueGroup && Array.isArray(med.generiqueGroup.equivalents) && med.generiqueGroup.equivalents.length
          ? `<div style="margin-bottom:6px;font-size:12px;color:#334155"><strong>Groupe :</strong> ${esc(med.generiqueGroup.libelle)}</div>` +
            med.generiqueGroup.equivalents
              .slice(0, 18)
              .map(
                (eq) =>
                  `<button type="button" class="bdpm-gen-btn" data-cis="${esc(eq.cis)}">${esc(eq.denomination || "CIS " + eq.cis)}</button>`
              )
              .join("")
          : `<span style="color:#64748b;font-size:12px">Aucun groupe générique rattaché dans la BDPM.</span>`;

      const selectBtn =
        typeof opts.onSelect === "function"
          ? `<button type="button" class="bdpm-btn" data-action="select-med">Utiliser ce médicament</button>`
          : "";

      detailEl.innerHTML = `
        <h4>${esc(med.denomination)}</h4>
        <div class="bdpm-links">
          <a class="bdpm-link" href="${esc(safeUrl(med.rcpUrl))}" target="_blank" rel="noopener noreferrer">RCP officiel ↗</a>
          <a class="bdpm-link alt" href="${esc(safeUrl(med.noticeUrl))}" target="_blank" rel="noopener noreferrer">Notice patient ↗</a>
          <a class="bdpm-link alt" href="${esc(safeUrl(med.ficheUrl))}" target="_blank" rel="noopener noreferrer">Fiche BDPM ↗</a>
          ${selectBtn}
        </div>
        ${infosHtml}
        <dl class="bdpm-kv">
          <dt>Code CIS</dt><dd><code>${esc(med.cis)}</code></dd>
          <dt>Forme</dt><dd>${esc(med.forme || EMPTY_VALUE)}</dd>
          <dt>Voies</dt><dd>${esc(med.voies || EMPTY_VALUE)}</dd>
          <dt>Statut AMM</dt><dd>${esc(med.statutAmm || EMPTY_VALUE)}</dd>
          <dt>Commercialisation</dt><dd>${esc(med.commercialisation || EMPTY_VALUE)}</dd>
          <dt>Titulaire</dt><dd>${esc(med.titulaire || EMPTY_VALUE)}</dd>
          <dt>Prescription (CPD)</dt><dd>${med.cpd && med.cpd.length ? esc(med.cpd.join(" · ")) : EMPTY_VALUE}</dd>
        </dl>
        <h5>Présentations &amp; CIP (${(med.presentations || []).length})</h5>
        ${
          presRows
            ? `<table class="bdpm-table"><thead><tr><th>CIP13</th><th>Présentation</th><th>Prix TTC</th><th>Remb.</th></tr></thead><tbody>${presRows}</tbody></table>`
            : `<p style="color:#64748b;font-size:12px">${EMPTY_VALUE}</p>`
        }
        <h5>Composition</h5>
        ${compoHtml ? `<ul style="margin:0;padding-left:18px;font-size:12.5px">${compoHtml}</ul>` : `<p style="color:#64748b;font-size:12px">${EMPTY_VALUE}</p>`}
        <h5>Génériques &amp; équivalents</h5>
        <div>${genHtml}</div>
      `;

      detailEl.querySelectorAll("[data-cis]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const targetCis = btn.getAttribute("data-cis");
          detailEl.innerHTML = `<p style="color:#64748b">Chargement de la fiche CIS ${esc(targetCis)}…</p>`;
          try {
            const next = await getByCis(targetCis);
            renderDetail(detailEl, next, opts);
          } catch (err) {
            detailEl.innerHTML = `<p style="color:#b91c1c">Erreur chargement BDPM : ${esc(err.message)}</p>`;
          }
        });
      });

      const selectAction = detailEl.querySelector('[data-action="select-med"]');
      if (selectAction && typeof opts.onSelect === "function") {
        selectAction.addEventListener("click", () => opts.onSelect(med));
      }
    }

    function mountBdpmWidget(container, options) {
      injectStyles();
      const opts = options || {};
      const wrap = document.createElement("div");
      wrap.className = "bdpm-root";
      wrap.innerHTML = `
        <div class="bdpm-head">
          <div>
            <h3 class="bdpm-title">Référentiel Officiel BDPM — Médicaments</h3>
            <div style="font-size:12px;color:#475569">Recherche par nom, substance active, code CIS ou CIP7/CIP13</div>
          </div>
          <span class="bdpm-sync" data-role="sync">Vérification synchro…</span>
        </div>
        <div class="bdpm-search-row">
          <input type="search" class="bdpm-input" data-role="q" placeholder="Ex : Doliprane, Paracétamol, 60002283, 3400930001234…" aria-label="Rechercher un médicament BDPM" />
          <button type="button" class="bdpm-btn" data-role="go">Rechercher</button>
          ${opts.onClose ? `<button type="button" class="bdpm-btn bdpm-btn-ghost" data-role="close">Fermer</button>` : ""}
        </div>
        <div class="bdpm-filters">
          <label><input type="checkbox" data-role="onlyComm" checked /> Commercialisés uniquement</label>
          <label><input type="checkbox" data-role="onlyGen" /> Avec groupe générique</label>
          <span data-role="count" style="margin-left:auto;color:#64748b"></span>
        </div>
        <div class="bdpm-layout">
          <div class="bdpm-list" data-role="list"><p style="color:#64748b;font-size:13px;margin:0">Saisissez au moins 2 caractères pour lancer la recherche instantanée.</p></div>
          <div class="bdpm-detail" data-role="detail"><p style="color:#64748b;margin:0">Sélectionnez un médicament pour afficher sa fiche officielle (CIP, composition, génériques, alertes ANSM, RCP &amp; Notice).</p></div>
        </div>
        <div class="bdpm-license">${esc(LICENSE_TEXT)} <a href="${esc(LICENSE_URL)}" target="_blank" rel="noopener noreferrer">Voir la licence ↗</a></div>
      `;
      container.innerHTML = "";
      container.appendChild(wrap);

      const syncEl = wrap.querySelector('[data-role="sync"]');
      const qEl = wrap.querySelector('[data-role="q"]');
      const goEl = wrap.querySelector('[data-role="go"]');
      const onlyCommEl = wrap.querySelector('[data-role="onlyComm"]');
      const onlyGenEl = wrap.querySelector('[data-role="onlyGen"]');
      const countEl = wrap.querySelector('[data-role="count"]');
      const listEl = wrap.querySelector('[data-role="list"]');
      const detailEl = wrap.querySelector('[data-role="detail"]');
      const closeEl = wrap.querySelector('[data-role="close"]');

      if (closeEl && typeof opts.onClose === "function") {
        closeEl.addEventListener("click", opts.onClose);
      }

      getHealth()
        .then((h) => {
          const dt = h.lastSyncAt ? new Date(h.lastSyncAt).toLocaleDateString("fr-FR") : "n/c";
          const ok = h.status === "ok";
          syncEl.textContent = ok
            ? `BDPM synchro : ${dt} (${Number(h.totalSpecialites || 0).toLocaleString("fr-FR")} spéc.)`
            : `BDPM mode dégradé (${dt})`;
          if (!ok) syncEl.classList.add("degraded");
        })
        .catch(() => {
          syncEl.textContent = "BDPM hors ligne / indisponible";
          syncEl.classList.add("degraded");
        });

      let timer = null;
      async function runSearch() {
        const q = qEl.value.trim();
        if (q.length < 2) {
          listEl.innerHTML = `<p style="color:#64748b;font-size:13px;margin:0">Saisissez au moins 2 caractères pour lancer la recherche.</p>`;
          countEl.textContent = "";
          return;
        }
        listEl.innerHTML = `<p style="color:#64748b;font-size:13px;margin:0">Recherche en cours…</p>`;
        try {
          const hits = await search(q, {
            limit: 30,
            onlyCommercialized: onlyCommEl.checked,
            onlyGenerics: onlyGenEl.checked,
          });
          countEl.textContent = `${hits.length} résultat${hits.length > 1 ? "s" : ""}`;
          if (!hits.length) {
            listEl.innerHTML = `<p style="color:#64748b;font-size:13px;margin:0">Aucun médicament trouvé pour « ${esc(q)} ».</p>`;
            return;
          }
          listEl.innerHTML = hits
            .map(
              (h) => `
              <button type="button" class="bdpm-item" data-cis="${esc(h.cis)}">
                <div class="bdpm-item-name">${esc(h.denomination)}</div>
                <div class="bdpm-item-sub">
                  <span>CIS ${esc(h.cis)}</span>
                  <span class="bdpm-badge ${h.commercialisee ? "ok" : ""}">${h.commercialisee ? "Commercialisé" : "Non comm."}</span>
                  ${h.generiqueGroupId ? `<span class="bdpm-badge gen">Générique</span>` : ""}
                  ${h.hasImportantInfo ? `<span class="bdpm-badge warn">Alerte ANSM</span>` : ""}
                </div>
                ${h.substances ? `<div style="font-size:11px;color:#64748b;margin-top:3px">${esc(h.substances)}</div>` : ""}
              </button>`
            )
            .join("");

          listEl.querySelectorAll(".bdpm-item").forEach((btn) => {
            btn.addEventListener("click", async () => {
              listEl.querySelectorAll(".bdpm-item").forEach((b) => b.classList.remove("active"));
              btn.classList.add("active");
              const cis = btn.getAttribute("data-cis");
              detailEl.innerHTML = `<p style="color:#64748b">Chargement de la fiche officielle…</p>`;
              try {
                const med = await getByCis(cis);
                renderDetail(detailEl, med, opts);
              } catch (err) {
                detailEl.innerHTML = `<p style="color:#b91c1c">Impossible de charger la fiche CIS ${esc(cis)} : ${esc(err.message)}</p>`;
              }
            });
          });
        } catch (err) {
          listEl.innerHTML = `<p style="color:#b91c1c;font-size:13px">Erreur réseau BDPM : ${esc(err.message)}</p>`;
        }
      }

      qEl.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(runSearch, 200);
      });
      goEl.addEventListener("click", runSearch);
      onlyCommEl.addEventListener("change", runSearch);
      onlyGenEl.addEventListener("change", runSearch);

      if (opts.initialQuery) {
        qEl.value = opts.initialQuery;
        runSearch();
      }
      setTimeout(() => qEl.focus(), 40);
      return wrap;
    }

    function openBdpmModal(options) {
      injectStyles();
      const existing = document.getElementById("bdpm-global-modal");
      if (existing) existing.remove();

      const backdrop = document.createElement("div");
      backdrop.id = "bdpm-global-modal";
      backdrop.className = "bdpm-modal-backdrop";
      backdrop.setAttribute("role", "dialog");
      backdrop.setAttribute("aria-modal", "true");
      backdrop.setAttribute("aria-label", "Référentiel Officiel BDPM");

      const card = document.createElement("div");
      card.className = "bdpm-modal-card";
      backdrop.appendChild(card);

      function close() {
        document.removeEventListener("keydown", onKey);
        backdrop.remove();
      }
      function onKey(e) {
        if (e.key === "Escape") close();
      }
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) close();
      });
      document.addEventListener("keydown", onKey);

      document.body.appendChild(backdrop);
      mountBdpmWidget(card, { ...(options || {}), onClose: close });
      return { close };
    }

    return {
      baseUrl: apiBase,
      licenseText: LICENSE_TEXT,
      licenseUrl: LICENSE_URL,
      getMeta,
      getHealth,
      getSearchIndex,
      search,
      getByCis,
      getByCip,
      mountBdpmWidget,
      openBdpmModal,
    };
  }

  const defaultInstance = createClient(DEFAULT_BASE_URL);
  defaultInstance.createClient = createClient;
  root.BDPMClient = defaultInstance;
})(typeof window !== "undefined" ? window : globalThis);
