// Move-out Witness API proxy (Cloudflare Worker).
// Calls Nebius Token Factory directly (OpenAI-compatible endpoint). The API key is a Worker secret.
// Rate limits protect the small credit balance: per IP per minute, per IP per day, global per day.

const TF_URL = "https://api.tokenfactory.nebius.com/v1/chat/completions";
const VISION_MODEL = "nvidia/Nemotron-3.5-Super-VL";
const TEXT_MODEL = "Qwen/Qwen3-30B-A3B-Instruct-2507";
// USD per 1M tokens, from the Token Factory model catalog (checked 2026-12-23)
const PRICE = {
  [VISION_MODEL]: { in: 0.30, out: 0.90 },
  [TEXT_MODEL]: { in: 0.10, out: 0.30 },
};
const LIMITS = { ipPerMinute: 4, ipPerDay: 30, globalPerDay: 400 };
const MAX_IMAGE_CHARS = 900000; // about 650 KB per base64 JPEG

const COMPARE_PROMPT = `You compare two photos of the same rental room area taken from roughly the same position. IMAGE A was taken at move-in, IMAGE B at move-out.
List every visible difference in the room surfaces (walls, floor, baseboard, window, ceiling, fixtures). Also list damage or marks (holes, dents, scratches, stains, scuffs, cracks) that are visible in BOTH photos as "pre-existing", so the tenant is not blamed for them. Do not list normal fixtures such as outlets, switches, windows or radiators as findings.
Do not judge legal responsibility, normal wear or cost. Only describe what you can see. If you are unsure, set confidence to "low".
Return ONLY JSON, no markdown:
{"findings":[{"id":1,"status":"new" or "pre-existing","item":"short name","surface":"wall|floor|baseboard|window|ceiling|fixture|other","description":"one sentence of what is visible","box":[x1,y1,x2,y2],"confidence":"high|medium|low"}],"unchanged_note":"one sentence"}
box is the region in IMAGE B, coordinates normalised 0-1000 (x to the right, y down).`;

function cors(origin) {
  const ok = /^https:\/\/didrod205\.github\.io$/.test(origin || "") || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin || "");
  return {
    "Access-Control-Allow-Origin": ok ? origin : "https://didrod205.github.io",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Vary": "Origin",
  };
}
function json(data, status, origin) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...cors(origin) } });
}

async function bump(env, key, ttl) {
  const n = parseInt((await env.RL.get(key)) || "0", 10) + 1;
  await env.RL.put(key, String(n), { expirationTtl: ttl });
  return n;
}
async function rateLimit(env, ip) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const minute = now.toISOString().slice(0, 16);
  const g = parseInt((await env.RL.get(`g:${day}`)) || "0", 10);
  if (g >= LIMITS.globalPerDay) return "The demo reached its daily limit. Please try again tomorrow.";
  const m = await bump(env, `m:${ip}:${minute}`, 120);
  if (m > LIMITS.ipPerMinute) return "Too many requests. Please wait a minute.";
  const d = await bump(env, `d:${ip}:${day}`, 90000);
  if (d > LIMITS.ipPerDay) return "Daily limit for this connection reached.";
  await bump(env, `g:${day}`, 90000);
  return null;
}

async function callTF(env, body) {
  const t0 = Date.now();
  const r = await fetch(TF_URL, {
    method: "POST",
    headers: { "Authorization": `Bearer ${env.NEBIUS_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const ms = Date.now() - t0;
  if (!r.ok) throw new Error(`Token Factory HTTP ${r.status}`);
  const j = await r.json();
  const u = j.usage || {};
  const p = PRICE[body.model];
  const cost = p ? ((u.prompt_tokens || 0) * p.in + (u.completion_tokens || 0) * p.out) / 1e6 : null;
  return { text: (j.choices?.[0]?.message?.content || "").trim(), trace: { model: body.model, ms, prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, reasoning_tokens: u.completion_tokens_details?.reasoning_tokens ?? null, image_tokens: u.prompt_tokens_details?.multimodal_tokens?.image ?? null, usd: cost } };
}

function parseJSON(text) {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e < 0) throw new Error("Model did not return JSON");
  return JSON.parse(text.slice(s, e + 1));
}

function cleanFindings(obj) {
  const list = Array.isArray(obj.findings) ? obj.findings : [];
  return list.slice(0, 12).map((f, i) => ({
    id: i + 1,
    status: f.status === "pre-existing" ? "pre-existing" : "new",
    item: String(f.item || "change").slice(0, 60),
    surface: String(f.surface || "other").slice(0, 20),
    description: String(f.description || "").slice(0, 240),
    box: Array.isArray(f.box) && f.box.length === 4 ? f.box.map((v) => Math.max(0, Math.min(1000, Number(v) || 0))) : null,
    confidence: ["high", "medium", "low"].includes(f.confidence) ? f.confidence : "low",
  }));
}

async function compare(env, req) {
  const b = await req.json();
  for (const k of ["before", "after"]) {
    if (typeof b[k] !== "string" || !b[k].startsWith("data:image/jpeg;base64,") || b[k].length > MAX_IMAGE_CHARS) throw new Error("Send two JPEG photos (the page resizes them for you).");
  }
  const out = await callTF(env, {
    model: VISION_MODEL, temperature: 0.1, max_tokens: 4000,
    messages: [{ role: "user", content: [
      { type: "text", text: "IMAGE A = move-in photo:" }, { type: "image_url", image_url: { url: b.before } },
      { type: "text", text: "IMAGE B = move-out photo:" }, { type: "image_url", image_url: { url: b.after } },
      { type: "text", text: COMPARE_PROMPT },
    ] }],
  });
  const parsed = parseJSON(out.text);
  return { findings: cleanFindings(parsed), unchanged_note: String(parsed.unchanged_note || "").slice(0, 240), trace: out.trace };
}

async function letter(env, req) {
  const b = await req.json();
  const f = cleanFindings({ findings: b.findings || [] });
  const ctx = {
    address: String(b.address || "").slice(0, 120), movein_date: String(b.movein_date || "").slice(0, 20), moveout_date: String(b.moveout_date || "").slice(0, 20),
    findings: f.map(({ id, status, item, description, confidence }) => ({ id, status, item, description, confidence })),
  };
  const out = await callTF(env, {
    model: TEXT_MODEL, temperature: 0.3, max_tokens: 700,
    messages: [
      { role: "system", content: "You write short, calm, factual messages from a tenant to a landlord about the move-out inspection. Use only the facts given. Never invent damage, costs, laws or dates. Mention that photo pairs and SHA-256 fingerprints are attached. Under 170 words. Plain text, no markdown, no placeholders in brackets." },
      { role: "user", content: `Facts as JSON: ${JSON.stringify(ctx)}\nWrite the message. Say which marks were already there at move-in (pre-existing), list the new changes the tenant noticed, and ask the landlord to confirm the deposit deductions in writing with itemised costs.` },
    ],
  });
  return { message: out.text, trace: out.trace };
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin");
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(origin) });
    if (req.method === "GET" && url.pathname === "/health") return json({ ok: true, vision: VISION_MODEL, text: TEXT_MODEL }, 200, origin);
    if (req.method !== "POST" || !["/compare", "/letter"].includes(url.pathname)) return json({ error: "Not found" }, 404, origin);
    if (parseInt(req.headers.get("Content-Length") || "0", 10) > 2000000) return json({ error: "Request too large" }, 413, origin);
    const ip = req.headers.get("CF-Connecting-IP") || "unknown";
    const limited = await rateLimit(env, ip);
    if (limited) return json({ error: limited }, 429, origin);
    try {
      const data = url.pathname === "/compare" ? await compare(env, req) : await letter(env, req);
      return json(data, 200, origin);
    } catch (e) {
      return json({ error: String(e.message || e).slice(0, 200) }, 502, origin);
    }
  },
};
