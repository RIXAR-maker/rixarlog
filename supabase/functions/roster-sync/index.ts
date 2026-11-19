// RIXARLOG · sincroniza la programación (calendario iCal publicado por el propio piloto)
// Programado (x-cron-secret): todos los usuarios con enlace. Manual (JWT): solo el usuario.
// El enlace nunca sale del servidor; solo se guardan los eventos creados por AIMS eCrew.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import { parseIcs, calendarUrl } from "./parse.js";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
const secret = async (n: string) => (await db.from("app_secrets").select("value").eq("name", n).single()).data?.value || "";
const MAX = 5 * 1024 * 1024;

async function fetchIcs(raw: string) {
  const url = calendarUrl(raw);
  if (!url) throw new Error("Enlace no admitido (debe ser un calendario de iCloud, Google u Outlook)");
  const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, { signal: ac.signal, redirect: "follow", headers: { "User-Agent": "RIXARLOG-roster/1.0", Accept: "text/calendar" } });
    if (!r.ok) throw new Error("El calendario respondió " + r.status + (r.status === 404 ? " (¿has desactivado el calendario público?)" : ""));
    const buf = await r.arrayBuffer(); if (buf.byteLength > MAX) throw new Error("Calendario demasiado grande");
    const text = new TextDecoder().decode(buf);
    if (!text.includes("BEGIN:VCALENDAR")) throw new Error("El enlace no devuelve un calendario");
    return text;
  } finally { clearTimeout(to); }
}

const same = (a: any, b: any) => ["kind", "code", "flight_no", "dep", "arr", "start_utc", "end_utc", "registration"].every((k) =>
  k.endsWith("_utc") ? (a[k] ? Date.parse(a[k]) : 0) === (b[k] ? Date.parse(b[k]) : 0) : (a[k] || null) === (b[k] || null));

async function syncUser(uid: string, url: string) {
  try {
    const parsed = parseIcs(await fetchIcs(url));
    const { data: old, error } = await db.from("roster_events").select("*").eq("user_id", uid); if (error) throw error;
    const byId = new Map((old || []).map((r: any) => [r.ext_id, r]));
    const now = new Date().toISOString(); let added = 0, changed = 0, cancelled = 0;
    const rows = parsed.map((p: any) => {
      const o: any = byId.get(p.ext_id);
      const diff = o && (!same(o, p) || o.cancelled);
      if (!o) added++; else if (diff) changed++;
      return { ...p, user_id: uid, cancelled: false, updated_at: now, changed_at: o ? (diff ? now : o.changed_at) : null };
    });
    for (let i = 0; i < rows.length; i += 500) {
      const { error: e } = await db.from("roster_events").upsert(rows.slice(i, i + 500), { onConflict: "user_id,ext_id" }); if (e) throw e;
    }
    // actividades futuras que han desaparecido del calendario: canceladas (las pasadas se conservan)
    const seen = new Set(parsed.map((p: any) => p.ext_id));
    const gone = (old || []).filter((r: any) => !seen.has(r.ext_id) && !r.cancelled && Date.parse(r.start_utc) > Date.now()).map((r: any) => r.id);
    if (gone.length) { cancelled = gone.length; const { error: e } = await db.from("roster_events").update({ cancelled: true, changed_at: now }).in("id", gone); if (e) throw e; }
    await db.from("roster_sources").update({ last_sync: now, last_error: null, last_count: parsed.length }).eq("user_id", uid);
    return { ok: true, count: parsed.length, added, changed, cancelled };
  } catch (e) {
    const msg = String((e as Error).message || e).slice(0, 300);
    await db.from("roster_sources").update({ last_sync: new Date().toISOString(), last_error: msg }).eq("user_id", uid);
    return { ok: false, error: msg };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const cron = req.headers.get("x-cron-secret");
    if (cron && cron === (await secret("cron_secret"))) {
      const { data } = await db.from("roster_sources").select("user_id,url"); const out: unknown[] = [];
      for (const s of data || []) out.push({ id: s.user_id, ...(await syncUser(s.user_id, s.url)) });
      return json({ ok: true, out });
    }
    const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: ud, error: ue } = await db.auth.getUser(jwt);
    if (ue || !ud?.user) return json({ error: "No autorizado" }, 401);
    const { data: s } = await db.from("roster_sources").select("url").eq("user_id", ud.user.id).maybeSingle();
    if (!s) return json({ error: "Sin enlace de calendario" }, 400);
    return json(await syncUser(ud.user.id, s.url));
  } catch (e) { return json({ error: String(e) }, 500); }
});
