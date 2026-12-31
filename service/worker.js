// ============================================================================
// Upload service of the Bravo LED Manager config library (Cloudflare Worker).
//   GET  /            status text (also tells if something is not set up)
//   GET  /v1/aircraft all reported aircraft (read by the library's workflow)
//   POST /v1/aircraft {id, title, sim}      adds an aircraft at once
//   POST /v1/configs  {info, config}        opens a pull request in the library
//   POST /v1/downloads {id}  counts a download; once per day, config and internet address
//   GET  /v1/downloads       all counts (read by the library's workflow)
// Needs: D1 database bound as DB (tables: schema.sql), secrets GITHUB_TOKEN
// (this one repository only: Contents + Pull requests, read and write) and SALT.
// The internet address is only used for the daily limits and to count a download once: stored as a hash with
// a secret salt and the date, deleted after two days.
// ============================================================================

const REPO = "mskilja/BravoLEDManager_Configs";
const BRANCH = "main";
const LIMITS = { config: 5, aircraft: 100, allConfigs: 40, allAircraft: 5000, download: 50, allDownloads: 5000 };   // per day
const MAX_CONFIG = 100 * 1024;
const MAX_BODY = 250 * 1024;
const MAX_SIMVARS = 200;
const SIMS = ["2020", "2024"];
const CONFIG_ID = /^[a-z0-9_-]{3,80}$/;

export default {
  async fetch(request, env) {
    try {
      const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
      if (request.method === "GET" && path === "/") return await status(env);
      if (request.method === "GET" && path === "/v1/aircraft") return await listAircraft(env);
      if (request.method === "POST" && path === "/v1/aircraft") return await addAircraft(request, env);
      if (request.method === "GET" && path === "/v1/downloads") return await listDownloads(env);
      if (request.method === "POST" && path === "/v1/downloads") return await countDownload(request, env);
      if (request.method === "POST" && path === "/v1/configs") return await addConfig(request, env);
      return answer(404, "Not found.");
    } catch (e) {
      if (e instanceof Refused) return answer(e.status, e.message);
      console.error(e);
      if (e instanceof GitHubError) return answer(502, `The library did not accept the config: ${e.message}`);
      return answer(500, "The service has a problem. Try again later.");
    }
  }
};

class Refused extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Error of GitHub in plain words. The text is shown to the user: never put the key or GitHub's answer into it. */
class GitHubError extends Error {
  constructor(status, method, path) {
    const reason = status === 401 ? "the GitHub key of the service is wrong or has expired"
      : status === 403 && method !== "GET" ? "the GitHub key of the service may not write (needed: Contents and Pull requests = Read and write)"
      : status === 404 ? "the GitHub key of the service has no access to the library" : "GitHub has a problem, try again later";
    super(`${reason}. (GitHub ${status}, ${method} ${path.split("?")[0].split("/").slice(0, 2).join("/")})`);
  }
}

function answer(status, message, more = {}) {
  return Response.json({ ok: status < 300, message, ...more }, { status });
}

// ---------------------------------------------------------------- Status

async function status(env) {
  const missing = [];
  if (!env.GITHUB_TOKEN) missing.push("secret GITHUB_TOKEN");
  if (!env.SALT) missing.push("secret SALT");
  if (!env.DB) missing.push("D1 binding DB");
  else {
    try { await env.DB.batch([env.DB.prepare("SELECT 1 FROM aircraft LIMIT 1"), env.DB.prepare("SELECT 1 FROM usage LIMIT 1"), env.DB.prepare("SELECT 1 FROM downloads LIMIT 1")]); }
    catch { missing.push("database tables (schema.sql)"); }
  }
  if (missing.length) return answer(503, "Not ready. Missing: " + missing.join(", "));
  return answer(200, "Bravo LED Manager upload service is ready.");
}

// ---------------------------------------------------------------- Aircraft

async function listAircraft(env) {
  const { results } = await env.DB.prepare("SELECT id, sim, title, added FROM aircraft ORDER BY id, sim").all();
  return Response.json({ aircraft: results });
}

async function addAircraft(request, env) {
  const body = await readJson(request, 2000);
  const id = aircraftId(body.id), title = text(body.title, "title", 120, true), sim = simulator(body.sim);
  await countUse(request, env, "aircraft", LIMITS.aircraft, LIMITS.allAircraft);
  const result = await env.DB.prepare("INSERT OR IGNORE INTO aircraft (id, sim, title, added) VALUES (?, ?, ?, ?)")
    .bind(id, sim, title, today()).run();
  return answer(200, result.meta.changes ? "Aircraft added." : "Aircraft is already in the list.");
}

// ---------------------------------------------------------------- Download counts

async function listDownloads(env) {
  const { results } = await env.DB.prepare("SELECT id, count FROM downloads").all();
  return Response.json({ downloads: Object.fromEntries(results.map(r => [r.id, r.count])) });
}

/** The id is not checked against the library: counts of unknown ids are never published. */
async function countDownload(request, env) {
  const id = matches((await readJson(request, 500)).id, "id", CONFIG_ID);
  await countUse(request, env, "download", LIMITS.download, LIMITS.allDownloads);
  const mark = await env.DB.prepare("INSERT OR IGNORE INTO usage (day, who, kind, count) VALUES (?, ?, ?, 1)")
    .bind(today(), await hashedAddress(request, env), "got:" + id).run();
  if (!mark.meta.changes) return answer(200, "Already counted today.");
  await env.DB.prepare("INSERT INTO downloads (id, count) VALUES (?, 1) ON CONFLICT (id) DO UPDATE SET count = count + 1").bind(id).run();
  return answer(200, "Counted.");
}

// ---------------------------------------------------------------- Config files

async function addConfig(request, env) {
  const body = await readJson(request, MAX_BODY);
  const config = checkConfig(body.config);
  const wish = body.info ?? {};
  const aircraft = aircraftId(wish.aircraft);
  if (aircraft.includes("/")) throw new Refused("info.aircraft must be the first part of the aircraft ID.");
  const key = text(body.key, "key", 200, true);
  if (key.length < 32) throw new Refused("key is too short.");

  const info = {
    format: 1,
    id: "", revision: 1,
    aircraft,
    variants: list(wish.variants, "variants", 30, v => aircraftId(aircraft + "/" + v).slice(aircraft.length + 1)),
    titles: list(wish.titles, "titles", 30, t => text(t, "titles", 120, true)),
    sims: list(wish.sims, "sims", 2, simulator),
    name: text(wish.name, "name", 80, true),
    purpose: text(wish.purpose, "purpose", 80, false),
    author: text(wish.author, "author", 40, false) || "anonymous",
    change: text(wish.change, "change", 500, false),
    fingerprint: matches(wish.fingerprint, "fingerprint", /^\d{1,3}-[0-9a-f]{64}$/),
    ledsUsed: number(wish.ledsUsed, "ledsUsed", 0, 28),
    needsDriver: wish.needsDriver === true,
    testedMinutes: number(wish.testedMinutes, "testedMinutes", 0, 100000),
    toolVersion: matches(wish.toolVersion, "toolVersion", /^\d{1,4}(\.\d{1,5}){1,3}$/),
    date: today(),
    owner: await sha256(key)
  };

  await countUse(request, env, "config", LIMITS.config, LIMITS.allConfigs);

  const github = githubClient(env);
  let kind = "New config";
  if (wish.id) {
    // A new revision of a config that is in the library, by its owner or as an improvement.
    info.id = matches(wish.id, "id", CONFIG_ID);
    if (!info.change) throw new Refused("change is required for an improvement.");
    const old = await github.readJson(`configs/${folder(aircraft)}/${info.id}.info.json`);
    if (!old || old.aircraft !== aircraft) throw new Refused("This config is not in the library any more.", 404);
    if (old.fingerprint === info.fingerprint && same(old.variants, info.variants)) throw new Refused("There is no difference to the config in the library.", 409);
    kind = old.owner === info.owner ? "New revision by the owner" : "Improvement by another user";
    info.revision = old.revision + 1;
    if (old.owner !== info.owner) { info.owner = old.owner; info.improvedBy = info.author; info.author = old.author; }
  } else {
    info.id = `${folder(aircraft).slice(0, 60)}-${randomHex(4)}`;
  }

  const base = `configs/${folder(aircraft)}/${info.id}`;
  const url = await github.openPullRequest(
    `upload/${info.id}-${randomHex(3)}`,
    `${kind}: ${info.id} (revision ${info.revision})`,
    describe(kind, info),
    { [`${base}.json`]: config, [`${base}.info.json`]: JSON.stringify(info, null, 2) + "\n" });
  return answer(201, "Thank you. The config appears in the library after a review.", { id: info.id, revision: info.revision, review: url });
}

/** Rejects anything that is not an LED config; the full check runs in the pull request. */
function checkConfig(value) {
  if (typeof value !== "string" || !value.trim()) throw new Refused("config is missing.");
  if (new TextEncoder().encode(value).length > MAX_CONFIG) throw new Refused("The config file is too large.", 413);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(value)) throw new Refused("The config file contains characters that are not allowed.");
  let json;
  try { json = JSON.parse(value.replace(/\/\*[\s\S]*?\*\//, "")); } catch { throw new Refused("The config file is not valid JSON."); }
  if (!json || !Array.isArray(json.simVars) || !Array.isArray(json.LEDs) || !json.LEDs.length) throw new Refused("This is not a Bravo LED config file.");
  if (json.simVars.length > MAX_SIMVARS || json.LEDs.length > 28) throw new Refused("Too many SimVars or LEDs.");
  const extra = Object.keys(json).filter(k => !["description", "version", "author", "simVars", "LEDs", "blink"].includes(k));
  if (extra.length) throw new Refused("Not allowed in a shared config: " + extra.slice(0, 5).join(", ").slice(0, 80));
  return value.replace(/\r\n?/g, "\n");
}

/** All texts of the user stand in a code block: no links, pictures or @mentions. */
function describe(kind, info) {
  const lines = [
    `Kind:      ${kind}`, `Aircraft:  ${info.aircraft}`, `Variants:  ${info.variants.join(", ")}`, `Titles:    ${info.titles.join(", ")}`,
    `Simulator: ${info.sims.join(", ")}`, `Name:      ${info.name}`, `Purpose:   ${info.purpose || "-"}`, `Author:    ${info.author}`,
    `Improved:  ${info.improvedBy || "-"}`, `Change:    ${info.change || "-"}`, `LEDs:      ${info.ledsUsed} of 28`,
    `Driver:    ${info.needsDriver ? "built-in LED driver needed" : "any"}`, `Tested:    ${info.testedMinutes} min (reported by the tool)`
  ].join("\n").replace(/`/g, "'");
  return "Sent with Bravo LED Manager " + info.toolVersion + ".\n\n```text\n" + lines + "\n```\n\n**Merge** = publish in the library. **Close** = refuse.\n";
}

// ---------------------------------------------------------------- Checks

async function readJson(request, maxBytes) {
  if (Number(request.headers.get("content-length") ?? 0) > maxBytes) throw new Refused("Too large.", 413);
  const raw = await request.arrayBuffer();
  if (raw.byteLength > maxBytes) throw new Refused("Too large.", 413);
  let json;
  try { json = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)); } catch { throw new Refused("Not valid JSON."); }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new Refused("Not valid JSON.");
  return json;
}

/** One line of plain text. */
function text(value, name, max, required) {
  const s = typeof value === "string" ? value.normalize("NFC").trim() : "";
  if (!s && required) throw new Refused(`${name} is missing.`);
  if (s.length > max) throw new Refused(`${name} is too long.`);
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/u.test(s)) throw new Refused(`${name} contains characters that are not allowed.`);
  return s;
}

function matches(value, name, regex) {
  if (typeof value !== "string" || !regex.test(value)) throw new Refused(`${name} is not valid.`);
  return value;
}

function number(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Refused(`${name} is not valid.`);
  return value;
}

function list(value, name, max, check) {
  if (!Array.isArray(value) || !value.length || value.length > max) throw new Refused(`${name} is not valid.`);
  return [...new Set(value.map(check))];
}

const simulator = value => { if (!SIMS.includes(value)) throw new Refused("sim must be 2020 or 2024."); return value; };

/** Same form as AircraftId in the tool: lower case, 1 to 4 parts, no path tricks. */
function aircraftId(value) {
  const id = text(value, "aircraft ID", 200, true);
  if (id !== id.toLowerCase() || !id.split("/").every(p => /^[^\\:*?"|]{1,80}$/.test(p) && p.trim() === p && !/^\.+$/.test(p)) || id.split("/").length > 4)
    throw new Refused("aircraft ID is not valid.");
  return id;
}

const folder = aircraft => aircraft.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "aircraft";
const same = (a, b) => Array.isArray(a) && [...a].sort().join("\n") === [...b].sort().join("\n");
const today = () => new Date().toISOString().slice(0, 10);
const randomHex = bytes => [...crypto.getRandomValues(new Uint8Array(bytes))].map(b => b.toString(16).padStart(2, "0")).join("");

async function sha256(value) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** Internet address as a hash that changes every day. */
async function hashedAddress(request, env) {
  if (!env.SALT) throw new Error("secret SALT is missing");
  const address = request.headers.get("cf-connecting-ip") ?? "unknown";
  // IPv6: a home connection owns the whole /64 block.
  const block = address.includes(":") ? address.split(":").slice(0, 4).join(":") : address;
  return (await sha256(`${env.SALT}|${today()}|${block}`)).slice(0, 32);
}

/** Daily limits: per internet address (as a hash) and for everybody together. */
async function countUse(request, env, kind, perAddress, forAll) {
  const day = today();
  const who = await hashedAddress(request, env);
  const add = env.DB.prepare("INSERT INTO usage (day, who, kind, count) VALUES (?, ?, ?, 1) ON CONFLICT (day, who, kind) DO UPDATE SET count = count + 1 RETURNING count");
  const mine = await add.bind(day, who, kind).first("count");
  if (mine > perAddress) throw new Refused("The limit for today is reached. Try again tomorrow.", 429);
  const all = await add.bind(day, "all", kind).first("count");
  if (all === 1) await env.DB.prepare("DELETE FROM usage WHERE day < date(?, '-1 day')").bind(day).run();
  if (all > forAll) throw new Refused("The library has received too much today. Try again tomorrow.", 429);
}

// ---------------------------------------------------------------- GitHub

function githubClient(env) {
  const api = env.GITHUB_API ?? "https://api.github.com";
  async function call(method, path, body, allow404) {
    const response = await fetch(`${api}/repos/${REPO}/${path}`, {
      method, body: body && JSON.stringify(body),
      headers: {
        authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28", "user-agent": "BravoLEDManager-Upload", "content-type": "application/json"
      }
    });
    if (allow404 && response.status === 404) return null;
    if (!response.ok) {
      console.error(`GitHub ${method} ${path}: ${response.status} ${(await response.text()).slice(0, 300)}`);
      throw new GitHubError(response.status, method, path);
    }
    return response.json();
  }
  return {
    async readJson(path) {
      const file = await call("GET", `contents/${path}?ref=${BRANCH}`, undefined, true);
      if (!file) return null;
      return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(file.content.replace(/\s/g, "")), c => c.charCodeAt(0))));
    },
    async openPullRequest(branch, title, body, files) {
      const head = (await call("GET", `git/ref/heads/${BRANCH}`)).object.sha;
      const baseTree = (await call("GET", `git/commits/${head}`)).tree.sha;
      const tree = await call("POST", "git/trees", {
        base_tree: baseTree,
        tree: Object.entries(files).map(([path, content]) => ({ path, mode: "100644", type: "blob", content }))
      });
      const commit = await call("POST", "git/commits", { message: title, tree: tree.sha, parents: [head] });
      await call("POST", "git/refs", { ref: `refs/heads/${branch}`, sha: commit.sha });
      return (await call("POST", "pulls", { title, body, head: branch, base: BRANCH, maintainer_can_modify: false })).html_url;
    }
  };
}
