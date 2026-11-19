// RIXARLOG · lector de calendarios iCal exportados por AIMS eCrew (sin dependencias; lo usan la función y los tests)
// Devuelve tramos y actividades en UTC. Ignora cualquier evento que no haya creado eCrew (eventos personales).

const unfold = (s) => s.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
const unesc = (v) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");

function props(block) {
  const out = {};
  for (const line of block.split("\n")) {
    const i = line.indexOf(":"); if (i < 0) continue;
    const [name, ...params] = line.slice(0, i).split(";");
    const p = {}; params.forEach((x) => { const [k, v] = x.split("="); p[(k || "").toUpperCase()] = v; });
    out[name.toUpperCase()] = { value: line.slice(i + 1), params: p };
  }
  return out;
}

// desfase (min) de una zona horaria IANA en un instante dado
function tzOffsetMin(tz, utcMs) {
  try {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    const q = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
    return (Date.UTC(+q.year, +q.month - 1, +q.day, +q.hour, +q.minute) - Math.floor(utcMs / 60000) * 60000) / 60000;
  } catch { return 0; }
}
function toUtc(prop) {
  if (!prop) return null;
  const v = prop.value.trim();
  if (/^\d{8}$/.test(v)) return { allDay: true, ms: Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8)) };
  const m = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/); if (!m) return null;
  const local = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (m[7] || !prop.params.TZID) return { allDay: false, ms: local };
  const tz = prop.params.TZID.replace(/^"|"$/g, "");
  let ms = local - tzOffsetMin(tz, local) * 60000; ms = local - tzOffsetMin(tz, ms) * 60000; // dos pasadas por cambio de hora
  return { allDay: false, ms };
}
// hora HHMM (UTC) más cercana a una referencia; con "after" nunca antes que la referencia
function at(hhmm, refMs, after) {
  const d = new Date(refMs); const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +hhmm.slice(0, 2), +hhmm.slice(2, 4));
  const c = [base - 864e5, base, base + 864e5];
  if (after) return c.find((x) => x >= refMs - 60000) ?? c[2];
  return c.reduce((a, b) => (Math.abs(b - refMs) < Math.abs(a - refMs) ? b : a));
}
const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
// "1501 - MAD (0745) - ACE (1030)"  ó  "1501 0745 MAD ACE 1030" (formato de la pantalla de eCrew)
const LEG = /^(.+?)\s+-\s+([A-Z0-9]{3,4})\s+\((\d{4})\)\s+-\s+([A-Z0-9]{3,4})\s+\((\d{4})\)/;
const LEG2 = /^([A-Z0-9]{0,3}\s?\d{2,5}[A-Z]?)\s+(\d{4})\s+([A-Z]{3,4})\s+([A-Z]{3,4})\s+(\d{4})\b/;
// devuelve [_, vuelo, origen, hora salida, destino, hora llegada]
const legOf = (l) => { let m = l.match(LEG); if (m) return m; m = l.match(LEG2); return m ? [m[0], m[1], m[3], m[2], m[4], m[5]] : null; };
// tipo IATA de eCrew → ICAO; matrícula sin guion → con guion (EC, G, D, F…)
const IATA_TYPE = { "319": "A319", "320": "A320", "321": "A321", "32A": "A320", "32B": "A321", "32N": "A20N", "32Q": "A21N", "31N": "A19N", "332": "A332", "333": "A333", "359": "A359", "E90": "E190", "E95": "E195", "290": "E290", "295": "E295", "AT7": "AT76", "CR9": "CRJ9" };
export const acType = (x) => (x ? IATA_TYPE[String(x).toUpperCase()] || String(x).toUpperCase() : null);
export function tailFmt(x) {
  if (!x) return null; x = String(x).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const two = /^(EC|CS|OE|OO|OY|OH|SE|LN|EI|PH|HB|SP|OK|OM|HA|YR|LZ|SX|9H|TC|VP|VQ|UR|ES|YL|LY|S5|9A|LX|TF|CN|SU|4X|5B)/;
  if (two.test(x)) return x.slice(0, 2) + "-" + x.slice(2);
  if (/^[GFDIM][A-Z]{4}$/.test(x)) return x[0] + "-" + x.slice(1);
  return x;
}

export function isEcrew(p) {
  const who = (p["X-APPLE-CREATOR-IDENTITY"] || {}).value || "";
  const desc = (p.DESCRIPTION || {}).value || "";
  return /aims/i.test(who) || /AIMS eCrew/i.test(desc);
}

export function parseIcs(text) {
  const out = [];
  const blocks = unfold(text).split("BEGIN:VEVENT").slice(1).map((b) => b.split("END:VEVENT")[0]);
  for (const b of blocks) {
    const p = props(b); if (!isEcrew(p)) continue;
    const uid = (p.UID || {}).value || ""; if (!uid) continue;
    const summary = ((p.SUMMARY || {}).value || "").replace(/\s+/g, " ").trim();
    const desc = unesc((p.DESCRIPTION || {}).value || "");
    const lines = desc.split("\n").map((l) => l.trim()).filter(Boolean)
      .filter((l) => !/^\*|^---/.test(l));
    const code = (summary.split(" ")[0] || "").toUpperCase();
    const s = toUtc(p.DTSTART), e = toUtc(p.DTEND);
    if (!s) continue;
    const details = lines.join("\n").slice(0, 1000);
    if (s.allDay) {
      out.push({ ext_id: uid + "#0", kind: "DAY", code, title: summary.slice(code.length).trim() || code, flight_no: null, dep: null, arr: null,
        start_utc: iso(s.ms), end_utc: iso(e ? e.ms : s.ms + 864e5), report_utc: null, debrief_utc: null, details, ac_type: null, registration: null });
      continue;
    }
    const rep = (desc.match(/Reporting time\s*:\s*(\d{4})/i) || [])[1];
    const deb = (desc.match(/Debriefing time\s*:\s*(\d{4})/i) || [])[1];
    const report = rep ? at(rep, s.ms) : null;
    let ref = report ?? s.ms; const legs = [];
    const ac = acType((desc.match(/(?:AC Type|A\/C Type|Aircraft)\s*:?\s*([A-Z0-9]{3,4})\b/i) || [])[1]);
    const reg = tailFmt((desc.match(/(?:Tail|Reg(?:istration)?)\s*:?\s*([A-Z0-9-]{4,7})\b/i) || [])[1]);
    for (const l of lines) {
      const m = legOf(l); if (!m) continue;
      const st = at(m[3], ref, true), en = at(m[5], st, true); ref = en;
      const tok = m[1].replace(/\s+/g, " ").trim();
      const isFlt = m[2] !== m[4] || /\d{2,}/.test(tok);
      legs.push({ kind: isFlt ? "FLT" : "DUTY", code: isFlt ? (tok.match(/^[A-Z]{3}$/) ? tok : "FLT") : tok.toUpperCase(), flight_no: isFlt ? tok : null,
        dep: m[2], arr: m[4], start_utc: iso(st), end_utc: iso(en), ac_type: isFlt ? ac : null, registration: isFlt ? reg : null });
    }
    const debrief = deb ? at(deb, ref, true) : null;
    if (!legs.length) legs.push({ kind: "DUTY", code, flight_no: null, dep: null, arr: null, start_utc: iso(s.ms), end_utc: iso(e ? e.ms : null), ac_type: null, registration: null });
    legs.forEach((g, i) => out.push({ ext_id: uid + "#" + i, title: summary, details, report_utc: i === 0 ? iso(report) : null,
      debrief_utc: i === legs.length - 1 ? iso(debrief) : null, ...g }));
  }
  return out.sort((a, b) => a.start_utc.localeCompare(b.start_utc));
}

export const ALLOWED_HOSTS = [/(^|\.)icloud\.com$/i, /(^|\.)google\.com$/i, /(^|\.)outlook\.office365\.com$/i, /(^|\.)outlook\.live\.com$/i];
export function calendarUrl(raw) {
  let u; try { u = new URL(String(raw).trim().replace(/^webcal:\/\//i, "https://")); } catch { return null; }
  if (u.protocol !== "https:" || !ALLOWED_HOSTS.some((r) => r.test(u.hostname))) return null;
  return u.toString();
}
