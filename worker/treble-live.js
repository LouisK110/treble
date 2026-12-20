// Treble Live – Zwischenstation zwischen der App und Sportradar (Darts, Testzugang)
// - hält den API-Schlüssel geheim (Cloudflare-Secret SR_KEY)
// - fragt Sportradar nur während einer WM-Session ab und nur, wenn jemand Treble offen hat
// - holt dabei alle Matches des Tages (laufende und beendete) mit einem einzigen Abruf
// - teilt die 1.000 Test-Abrufe automatisch bis zum Finale ein (Zähler im KV-Speicher TREBLE)

const BASE = 'https://api.sportradar.com/darts/trial/v2/en';
const QUOTA = 1000;          // Abrufe im Testzeitraum
const RESERVE = 25;          // Reserve für Tests / Notfälle
const MIN_GAP = 60 * 1000;   // nie öfter als einmal pro Minute

// Sessions der WM 2027 (Beginn in UTC = GMT) und geschätzte Dauer in Stunden
const SESSIONS = [
  ['2026-12-17T19:00Z', 4.5],
  ['2026-12-18T12:30Z', 4.5], ['2026-12-18T19:00Z', 4.5],
  ['2026-12-19T12:30Z', 4.5], ['2026-12-19T19:00Z', 4.5],
  ['2026-12-20T12:30Z', 4.5], ['2026-12-20T19:00Z', 4.5],
  ['2026-12-21T12:30Z', 4.5], ['2026-12-21T19:00Z', 4.5],
  ['2026-12-22T12:30Z', 4.5], ['2026-12-22T19:00Z', 4.5],
  ['2026-12-23T12:30Z', 4.5], ['2026-12-23T19:00Z', 4.5],
  ['2026-12-27T12:30Z', 5], ['2026-12-27T19:00Z', 5],
  ['2026-12-28T12:30Z', 5], ['2026-12-28T19:00Z', 5],
  ['2026-12-29T12:30Z', 5], ['2026-12-29T19:00Z', 5],
  ['2026-12-30T12:30Z', 5], ['2026-12-30T19:00Z', 5],
  ['2027-01-01T12:30Z', 4.5], ['2027-01-01T19:00Z', 4.5],
  ['2027-01-02T19:00Z', 4.5],
  ['2027-01-03T19:00Z', 4]
].map(([s, h]) => ({ start: Date.parse(s), end: Date.parse(s) + h * 3600e3 }));

const HEAD = {
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json; charset=utf-8'
};
const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: HEAD });

function liveSession(now) { return SESSIONS.find(s => now >= s.start - 10 * 60e3 && now < s.end) || null; }
function remainingSessionMs(now) {
  return SESSIONS.reduce((sum, s) => sum + Math.max(0, s.end - Math.max(now, s.start)), 0);
}

// „Littler, Luke“ → „Luke Littler“
function niceName(n) {
  if (!n) return null;
  const m = n.match(/^([^,]+),\s*(.+)$/);
  return m ? m[2] + ' ' + m[1] : n;
}

function simplify(raw) {
  const list = (raw && (raw.summaries || raw.sport_event_summaries)) || [];
  return list.map(x => {
    const ev = x.sport_event || {};
    const st = x.sport_event_status || {};
    const comp = (ev.competitors || []);
    const ctx = ev.sport_event_context || {};
    const statsC = (((x.statistics || {}).totals || {}).competitors) || [];
    const statOf = id => { const c = statsC.find(c => c.id === id); return c ? (c.statistics || {}) : {}; };
    return {
      id: ev.id,
      competition: (ctx.competition || {}).name || null,
      round: (ctx.round || {}).name || null,
      start: ev.start_time || null,
      status: st.status || null,
      matchStatus: st.match_status || null,
      score: [st.home_score ?? null, st.away_score ?? null],
      periods: (st.period_scores || []).map(p => [p.home_score, p.away_score, p.type || null, p.number || null]),
      leg: st.home_legs != null ? [st.home_legs, st.away_legs] : null,
      remaining: st.home_remaining_score != null ? [st.home_remaining_score, st.away_remaining_score] : null,
      thrower: st.thrower || null,
      players: comp.map(c => ({ name: niceName(c.name), qualifier: c.qualifier || null, stats: statOf(c.id) }))
    };
  });
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: HEAD });
    const url = new URL(req.url);
    const now = Date.now();
    if (!env.SR_KEY) return json({ ok: false, error: 'SR_KEY fehlt' }, 500);
    if (!env.TREBLE) return json({ ok: false, error: 'KV TREBLE fehlt' }, 500);

    let st = await env.TREBLE.get('state', 'json');
    if (!st) st = { used: 0, last: 0, data: null, raw: null };

    // Diagnose: wie viele Abrufe sind verbraucht?
    if (url.pathname === '/status') {
      return json({ ok: true, used: st.used, left: QUOTA - st.used, last: st.last, session: !!liveSession(now) });
    }

    const sess = liveSession(now);
    const force = url.pathname === '/test' && st.used < 20; // Testabruf nur ganz am Anfang erlaubt
    if (!sess && !force) return json({ ok: true, live: false, reason: 'keine Session', used: st.used, matches: st.data || [], ts: st.last });

    // Takt: verbleibende Session-Zeit / verbleibende Abrufe, mindestens 1 Minute
    const left = Math.max(0, QUOTA - RESERVE - st.used);
    const gap = left > 0 ? Math.max(MIN_GAP, remainingSessionMs(now) / left) : Infinity;
    const fresh = now - st.last < gap;
    if ((fresh || left <= 0) && !(force && st.used < QUOTA)) {
      return json({ ok: true, live: true, cached: true, ts: st.last, nextIn: Math.max(0, Math.round(st.last + gap - now)), used: st.used, matches: st.data || [] });
    }

    let raw;
    try {
      // alle Matches des Session-Tages (laufende UND beendete) mit einem Abruf
      const day = new Date((sess || { start: now }).start).toISOString().slice(0, 10);
      const r = await fetch(BASE + '/schedules/' + day + '/summaries.json', { headers: { 'x-api-key': env.SR_KEY, accept: 'application/json' } });
      st.used += 1;
      if (!r.ok) {
        st.last = now;
        await env.TREBLE.put('state', JSON.stringify(st));
        return json({ ok: false, error: 'Sportradar ' + r.status, used: st.used, matches: st.data || [], ts: st.last });
      }
      raw = await r.json();
    } catch (e) {
      return json({ ok: false, error: String(e), used: st.used, matches: st.data || [], ts: st.last });
    }
    st.data = simplify(raw).filter(m => !m.competition || /World Championship/i.test(m.competition));
    st.last = now;
    if (force) st.raw = JSON.stringify(raw).slice(0, 20000);
    await env.TREBLE.put('state', JSON.stringify(st));
    if (force) return json({ ok: true, test: true, used: st.used, matches: st.data, raw: JSON.parse(st.raw.length < 20000 ? st.raw : '{}') });
    return json({ ok: true, live: true, cached: false, ts: now, nextIn: Math.round(gap), used: st.used, matches: st.data });
  }
};
