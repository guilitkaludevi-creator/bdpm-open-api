#!/usr/bin/env node
/**
 * Pipeline de synchronisation quotidienne de la Base de Données Publique des Médicaments (BDPM).
 * Source officielle : https://base-donnees-publique.medicaments.gouv.fr/download/file/
 * Métadonnées       : https://www.data.gouv.fr/api/1/datasets/base-de-donnees-publique-des-medicaments-base-officielle/
 * Licence           : Licence Ouverte / Open Licence version 2.0 (Etalab) — réutilisation libre, attribution obligatoire, sans altération.
 *
 * Options :
 *   --dry-run   Télécharge, parse et vérifie l'intégrité sans écrire dans docs/
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const DOCS_DIR = path.join(ROOT_DIR, "docs");
const STAGING_DIR = path.join(DOCS_DIR, ".staging");
const HEALTH_PATH = path.join(DOCS_DIR, "health.json");

const DRY_RUN = process.argv.includes("--dry-run");
const BASE_URL = "https://base-donnees-publique.medicaments.gouv.fr/download/file/";
const DATAGOUV_DATASET_URL =
  "https://www.data.gouv.fr/api/1/datasets/base-de-donnees-publique-des-medicaments-base-officielle/";

const BDPM_FILES = [
  { key: "specialites", file: "CIS_bdpm.txt", required: true },
  { key: "presentations", file: "CIS_CIP_bdpm.txt", required: true },
  { key: "compositions", file: "CIS_COMPO_bdpm.txt", required: true },
  { key: "generiques", file: "CIS_GENER_bdpm.txt", required: true },
  { key: "cpd", file: "CIS_CPD_bdpm.txt", required: false },
  { key: "dispoSpec", file: "CIS_CIP_Dispo_Spec.txt", required: false },
  { key: "mitm", file: "CIS_MITM.txt", required: false },
];

const LICENSE = {
  name: "Licence Ouverte / Open Licence version 2.0 (Etalab)",
  url: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
  attribution:
    "Source : Base de Données Publique des Médicaments (BDPM) — ANSM / HAS / UNCAM — data.gouv.fr",
  datasetUrl:
    "https://www.data.gouv.fr/fr/datasets/base-de-donnees-publique-des-medicaments-base-officielle/",
  portalUrl: "https://base-donnees-publique.medicaments.gouv.fr/",
  unaltered: true,
};

// Table Windows-1252 (0x80..0x9F) pure JS pour garantir un décodage sans altération
const CP1252_EXTRA = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
  0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
  0x9e: 0x017e, 0x9f: 0x0178,
};

const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
let win1252Decoder = null;
try {
  win1252Decoder = new TextDecoder("windows-1252");
} catch {
  win1252Decoder = null;
}

function decodeCp1252(bytes) {
  if (win1252Decoder) return win1252Decoder.decode(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += String.fromCharCode(CP1252_EXTRA[b] ?? b);
  }
  return out;
}

/**
 * Décode strictement un buffer BDPM :
 * - Tente UTF-8 strict (CIS_CIP_bdpm.txt est en UTF-8).
 * - Bascule sur Windows-1252 sinon (CIS_bdpm.txt, COMPO, GENER, etc.).
 * - Retire le BOM UTF-8 éventuel.
 */
function decodeBdpmBuffer(buffer) {
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let encoding = "utf-8";
  let text;
  try {
    text = utf8FatalDecoder.decode(bytes);
  } catch {
    encoding = "windows-1252";
    text = decodeCp1252(bytes);
  }
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  return { text, encoding };
}

function log(level, step, data = {}) {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      level,
      service: "bdpm-sync",
      step,
      ...data,
    })
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, { retries = 3, timeoutMs = 45000, asBuffer = true } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "bdpm-open-api-sync/1.0 (+https://github.com/guilitkaludevi-creator/bdpm-open-api)",
        },
      });
      clearTimeout(timer);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
      }
      const result = asBuffer ? Buffer.from(await resp.arrayBuffer()) : await resp.json();
      log("info", "fetch_ok", { url, attempt, status: resp.status, durationMs: Date.now() - started });
      return result;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      log("warn", "fetch_retry", {
        url,
        attempt,
        retries,
        durationMs: Date.now() - started,
        error: err?.message || String(err),
      });
      if (attempt < retries) {
        const baseDelay = Math.pow(2, attempt - 1) * 1000;
        const jitter = Math.floor(Math.random() * 400);
        await sleep(baseDelay + jitter);
      }
    }
  }
  throw lastErr;
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function splitLines(text) {
  return text.split(/\r?\n/).filter((line) => line.length > 0);
}

function norm(val) {
  return typeof val === "string" ? val.trim() : "";
}

function ensureCleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

function writeJsonDeterministic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data), "utf8");
}

function hasMojibake(str) {
  return /\uFFFD|Ã©|Ã¨|Ãª|Ã |Ã§|Ã´|Ã»|Ã®|Ã‰|Ãˆ/.test(str);
}

function markHealthDegraded(errorMessage, durationMs, filesDownloaded, errors) {
  if (DRY_RUN) return;
  let existing = {};
  try {
    if (fs.existsSync(HEALTH_PATH)) {
      existing = JSON.parse(fs.readFileSync(HEALTH_PATH, "utf8"));
    }
  } catch {
    existing = {};
  }
  const nextHealth = {
    ...existing,
    status: "degraded",
    lastAttemptAt: new Date().toISOString(),
    lastError: String(errorMessage).slice(0, 500),
    metrics: {
      syncDurationMs: durationMs,
      filesDownloaded,
      errors,
    },
  };
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.writeFileSync(HEALTH_PATH, JSON.stringify(nextHealth, null, 2), "utf8");
}

async function main() {
  const startedAt = Date.now();
  const sources = [];
  const rawTexts = {};
  let filesDownloaded = 0;
  let errors = 0;

  try {
    // 1. Téléchargement des fichiers officiels BDPM
    for (const spec of BDPM_FILES) {
      const url = `${BASE_URL}${spec.file}`;
      try {
        const buf = await fetchWithRetry(url, { retries: 3, timeoutMs: 60000, asBuffer: true });
        const { text, encoding } = decodeBdpmBuffer(buf);
        rawTexts[spec.key] = text;
        filesDownloaded++;
        sources.push({
          key: spec.key,
          file: spec.file,
          url,
          encoding,
          bytes: buf.length,
          sha256: sha256Hex(buf),
        });
      } catch (err) {
        errors++;
        if (spec.required) {
          throw new Error(`Fichier critique inaccessible (${spec.file}): ${err?.message || err}`);
        }
        log("warn", "optional_file_skipped", { file: spec.file, error: err?.message || String(err) });
        rawTexts[spec.key] = "";
      }
    }

    // 2. Métadonnées data.gouv.fr (non bloquant)
    let datasetDataGouvUpdatedAt = null;
    try {
      const ds = await fetchWithRetry(DATAGOUV_DATASET_URL, {
        retries: 2,
        timeoutMs: 15000,
        asBuffer: false,
      });
      datasetDataGouvUpdatedAt = ds?.last_modified || ds?.last_update || null;
    } catch (err) {
      log("warn", "datagouv_meta_skipped", { error: err?.message || String(err) });
    }

    // 3. Parse CIS_bdpm.txt (sans altération des valeurs)
    const specialitesMap = new Map();
    for (const line of splitLines(rawTexts.specialites)) {
      const cols = line.split("\t");
      const cis = norm(cols[0]);
      if (!/^\d{7,9}$/.test(cis)) continue;
      if (specialitesMap.has(cis)) continue; // idempotence
      specialitesMap.set(cis, {
        cis,
        denomination: norm(cols[1]),
        forme: norm(cols[2]),
        voies: norm(cols[3]),
        statutAmm: norm(cols[4]),
        procedureAmm: norm(cols[5]),
        commercialisation: norm(cols[6]),
        dateAmm: norm(cols[7]),
        statutBdm: norm(cols[8]),
        numeroAutorisationEuro: norm(cols[9]),
        titulaire: norm(cols[10]),
        surveillanceRenforcee: norm(cols[11]),
        rcpUrl: `https://base-donnees-publique.medicaments.gouv.fr/affichageDoc.php?specid=${cis}&typedoc=R`,
        noticeUrl: `https://base-donnees-publique.medicaments.gouv.fr/affichageDoc.php?specid=${cis}&typedoc=N`,
        ficheUrl: `https://base-donnees-publique.medicaments.gouv.fr/extrait.php?specid=${cis}`,
        presentations: [],
        compositions: [],
        cpd: [],
        generiqueGroup: null,
        infosImportantes: [],
      });
    }

    // 4. Parse CIS_CIP_bdpm.txt (présentations, CIP7, CIP13, prix, remboursement)
    const cip13Seen = new Set();
    const cipToCis = new Map();
    let totalPresentations = 0;
    for (const line of splitLines(rawTexts.presentations)) {
      const cols = line.split("\t");
      const cis = norm(cols[0]);
      const spec = specialitesMap.get(cis);
      if (!spec) continue;
      const cip7 = norm(cols[1]);
      const cip13 = norm(cols[6]);
      const dedupKey = `${cis}:${cip13 || cip7}`;
      if (cip13Seen.has(dedupKey)) continue;
      cip13Seen.add(dedupKey);
      spec.presentations.push({
        cip7,
        cip13,
        libelle: norm(cols[2]),
        statutAdmin: norm(cols[3]),
        etatCommercialisation: norm(cols[4]),
        dateDeclaration: norm(cols[5]),
        agrementCollectivites: norm(cols[7]),
        tauxRemboursement: norm(cols[8]),
        prixHorsHonoraires: norm(cols[9]),
        prixHonoraires: norm(cols[10]),
        honorairesDispensation: norm(cols[11]),
        indicationsRemboursement: norm(cols[12]),
      });
      if (/^\d{13}$/.test(cip13)) cipToCis.set(cip13, cis);
      if (/^\d{7}$/.test(cip7)) cipToCis.set(cip7, cis);
      totalPresentations++;
    }

    // 5. Parse CIS_COMPO_bdpm.txt (substances actives SA et fractions thérapeutiques FT)
    for (const line of splitLines(rawTexts.compositions)) {
      const cols = line.split("\t");
      const cis = norm(cols[0]);
      const spec = specialitesMap.get(cis);
      if (!spec) continue;
      spec.compositions.push({
        designation: norm(cols[1]),
        codeSubstance: norm(cols[2]),
        substance: norm(cols[3]),
        dosage: norm(cols[4]),
        referenceDosage: norm(cols[5]),
        nature: norm(cols[6]),
      });
    }

    // 6. Parse CIS_GENER_bdpm.txt (groupes génériques)
    const genericGroups = new Map();
    for (const line of splitLines(rawTexts.generiques)) {
      const cols = line.split("\t");
      const groupId = norm(cols[0]);
      const groupLibelle = norm(cols[1]);
      const cis = norm(cols[2]);
      const typeCode = norm(cols[3]); // 0 princeps, 1 générique, 2 posologie adaptée, 4 générique substituable
      if (!groupId || !cis) continue;
      if (!genericGroups.has(groupId)) {
        genericGroups.set(groupId, { id: groupId, libelle: groupLibelle, members: [] });
      }
      const grp = genericGroups.get(groupId);
      const spec = specialitesMap.get(cis);
      if (!grp.members.some((m) => m.cis === cis)) {
        grp.members.push({
          cis,
          typeCode,
          denomination: spec ? spec.denomination : "",
        });
      }
      if (spec) {
        spec.generiqueGroup = {
          id: groupId,
          libelle: groupLibelle,
          typeCode,
        };
      }
    }

    // Attacher la liste des génériques/princeps du même groupe
    for (const grp of genericGroups.values()) {
      grp.members.sort((a, b) => a.typeCode.localeCompare(b.typeCode) || a.cis.localeCompare(b.cis));
      for (const m of grp.members) {
        const spec = specialitesMap.get(m.cis);
        if (spec && spec.generiqueGroup) {
          spec.generiqueGroup.equivalents = grp.members.filter((x) => x.cis !== m.cis).slice(0, 40);
          spec.generiqueGroup.totalMembers = grp.members.length;
        }
      }
    }

    // 7. Parse CIS_CPD_bdpm.txt (conditions de prescription et délivrance)
    for (const line of splitLines(rawTexts.cpd)) {
      const cols = line.split("\t");
      const cis = norm(cols[0]);
      const spec = specialitesMap.get(cis);
      if (!spec) continue;
      const condition = norm(cols[1]);
      if (condition && !spec.cpd.includes(condition)) {
        spec.cpd.push(condition);
      }
    }

    // 8. Parse CIS_CIP_Dispo_Spec.txt (ruptures & tensions d'approvisionnement ANSM)
    let totalImportantInfos = 0;
    for (const line of splitLines(rawTexts.dispoSpec)) {
      const cols = line.split("\t");
      const cis = norm(cols[0]);
      const spec = specialitesMap.get(cis);
      if (!spec) continue;
      const statut = norm(cols[3]);
      if (!statut) continue;
      const url = norm(cols[7]);
      const entry = {
        codeStatut: norm(cols[2]),
        dateDebut: norm(cols[4]),
        dateFin: norm(cols[6]),
        message: `${statut}${cols[5] ? " (MAJ " + norm(cols[5]) + ")" : ""}`,
        ...(url ? { url } : {}),
      };
      spec.infosImportantes.push(entry);
      totalImportantInfos++;
    }

    // 8b. Parse CIS_MITM.txt (médicaments d'intérêt thérapeutique majeur)
    for (const line of splitLines(rawTexts.mitm)) {
      const cols = line.split("\t");
      const cis = norm(cols[0]);
      const spec = specialitesMap.get(cis);
      if (!spec) continue;
      spec.mitm = true;
    }

    // 9. Contrôles d'intégrité stricts avant écriture
    const sortedCisList = [...specialitesMap.keys()].sort();
    const totalSpecialites = sortedCisList.length;
    if (totalSpecialites < 10000) {
      throw new Error(`Nombre de spécialités anormalement bas: ${totalSpecialites} (< 10000)`);
    }

    let mojibakeCount = 0;
    const sampleDenoms = [];
    for (const cis of sortedCisList) {
      const s = specialitesMap.get(cis);
      if (hasMojibake(s.denomination) || hasMojibake(s.forme)) mojibakeCount++;
      for (const p of s.presentations) {
        if (hasMojibake(p.libelle)) mojibakeCount++;
      }
      if (sampleDenoms.length < 3 && /DOLIPRANE 1000/i.test(s.denomination)) {
        sampleDenoms.push(s.denomination);
      }
    }
    if (mojibakeCount > 25) {
      throw new Error(`Détection d'anomalie d'encodage (mojibakeCount=${mojibakeCount})`);
    }

    // 10. Construction de l'index de recherche compact & des shards CIS/CIP
    const searchIndex = [];
    const cisShards = new Map(); // prefix2 -> { [cis]: obj }
    const cipShards = new Map(); // prefix3 -> { [cip]: cis }

    for (const cis of sortedCisList) {
      const s = specialitesMap.get(cis);
      const saList = [];
      for (const c of s.compositions) {
        if (c.nature === "SA" && c.substance && !saList.includes(c.substance)) {
          saList.push(c.substance);
        }
      }
      const substancesResume = saList.slice(0, 4).join(", ");
      const cip13List = s.presentations.map((p) => p.cip13).filter(Boolean).join(" ");
      searchIndex.push([
        s.cis,
        s.denomination,
        s.forme,
        s.commercialisation === "Commercialisée" ? 1 : 0,
        substancesResume,
        cip13List,
        s.generiqueGroup ? s.generiqueGroup.id : "",
        s.infosImportantes.length > 0 ? 1 : 0,
      ]);

      const prefix2 = cis.slice(-2); // 100 shards équilibrés (~350 Ko chacun)
      if (!cisShards.has(prefix2)) cisShards.set(prefix2, {});
      cisShards.get(prefix2)[cis] = s;
    }

    const sortedCips = [...cipToCis.keys()].sort();
    for (const cip of sortedCips) {
      const prefix3 = cip.slice(-2); // 100 shards équilibrés pour lookup CIP instantané
      if (!cipShards.has(prefix3)) cipShards.set(prefix3, {});
      cipShards.get(prefix3)[cip] = cipToCis.get(cip);
    }

    // Empreinte globale déterministe des sources pour éviter les commits inutiles
    const sourceFingerprint = sha256Hex(
      Buffer.from(sources.map((s) => `${s.file}:${s.sha256}`).sort().join("\n"), "utf8")
    );

    const prevMetaPath = path.join(DOCS_DIR, "meta.json");
    let prevFingerprint = null;
    if (fs.existsSync(prevMetaPath)) {
      try {
        prevFingerprint = JSON.parse(fs.readFileSync(prevMetaPath, "utf8")).sourceFingerprint || null;
      } catch {
        prevFingerprint = null;
      }
    }

    const durationMs = Date.now() - startedAt;
    const nowIso = new Date().toISOString();

    log("info", "integrity_ok", {
      totalSpecialites,
      totalPresentations,
      totalGenericsGroups: genericGroups.size,
      totalImportantInfos,
      mojibakeCount,
      cisShards: cisShards.size,
      cipShards: cipShards.size,
      sampleDenoms,
      sourceFingerprint,
      unchanged: prevFingerprint === sourceFingerprint,
      durationMs,
    });

    if (DRY_RUN) {
      log("info", "dry_run_complete", { durationMs });
      return;
    }

    // Si rien n'a changé dans les TSV officiels et que search-index.json existe déjà, on ne réécrit que health.json
    if (
      prevFingerprint === sourceFingerprint &&
      fs.existsSync(path.join(DOCS_DIR, "search-index.json")) &&
      fs.existsSync(path.join(DOCS_DIR, "by-cis"))
    ) {
      const health = {
        status: "ok",
        lastSyncAt: nowIso,
        unchanged: true,
        sourceFingerprint,
        totalSpecialites,
        totalPresentations,
        metrics: { syncDurationMs: durationMs, filesDownloaded, errors },
      };
      fs.writeFileSync(HEALTH_PATH, JSON.stringify(health, null, 2), "utf8");
      log("info", "sync_unchanged", { durationMs });
      return;
    }

    // 11. Écriture atomique via docs/.staging
    ensureCleanDir(STAGING_DIR);
    writeJsonDeterministic(path.join(STAGING_DIR, "search-index.json"), searchIndex);

    for (const [prefix, shard] of cisShards.entries()) {
      writeJsonDeterministic(path.join(STAGING_DIR, "by-cis", `${prefix}.json`), shard);
    }
    for (const [prefix, shard] of cipShards.entries()) {
      writeJsonDeterministic(path.join(STAGING_DIR, "by-cip", `${prefix}.json`), shard);
    }

    const meta = {
      schemaVersion: 1,
      lastSyncAt: nowIso,
      datasetDataGouvUpdatedAt,
      sourceFingerprint,
      totalSpecialites,
      totalPresentations,
      totalGenericsGroups: genericGroups.size,
      totalImportantInfos,
      license: LICENSE,
      endpoints: {
        meta: "./meta.json",
        health: "./health.json",
        searchIndex: "./search-index.json",
        byCis: "./by-cis/{cis[-2:]}.json",
        byCip: "./by-cip/{cip[-2:]}.json",
        rcpPattern: "https://base-donnees-publique.medicaments.gouv.fr/affichageDoc.php?specid={cis}&typedoc=R",
        noticePattern: "https://base-donnees-publique.medicaments.gouv.fr/affichageDoc.php?specid={cis}&typedoc=N",
      },
      sources,
    };

    const health = {
      status: "ok",
      lastSyncAt: nowIso,
      unchanged: false,
      sourceFingerprint,
      totalSpecialites,
      totalPresentations,
      totalGenericsGroups: genericGroups.size,
      totalImportantInfos,
      metrics: { syncDurationMs: durationMs, filesDownloaded, errors, mojibakeCount },
    };

    fs.writeFileSync(path.join(STAGING_DIR, "meta.json"), JSON.stringify(meta, null, 2), "utf8");
    fs.writeFileSync(path.join(STAGING_DIR, "health.json"), JSON.stringify(health, null, 2), "utf8");

    // Remplacement propre des seuls artefacts générés (préserve docs/index.html et docs/client/)
    fs.mkdirSync(DOCS_DIR, { recursive: true });
    for (const item of ["search-index.json", "meta.json", "health.json", "by-cis", "by-cip"]) {
      const target = path.join(DOCS_DIR, item);
      const src = path.join(STAGING_DIR, item);
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(src, target);
    }
    fs.rmSync(STAGING_DIR, { recursive: true, force: true });

    log("info", "sync_complete", {
      totalSpecialites,
      totalPresentations,
      totalGenericsGroups: genericGroups.size,
      durationMs: Date.now() - startedAt,
    });
  } catch (err) {
    errors++;
    const msg = err?.message || String(err);
    log("error", "sync_failed", { error: msg, durationMs: Date.now() - startedAt });
    fs.rmSync(STAGING_DIR, { recursive: true, force: true });
    markHealthDegraded(msg, Date.now() - startedAt, filesDownloaded, errors);
    process.exitCode = 1;
  }
}

main();
