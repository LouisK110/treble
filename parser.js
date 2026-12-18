/* Treble – liest die Wikipedia-Seite zur Darts-WM und macht daraus saubere Daten.
   Ergebnis: { matches:[...], bracket:{sections:[...], finals:{...}}, seeds:{name:seed} } */
(function (global) {
  const MONTHS = { January: 0, February: 1, March: 2, April: 3, May: 4, June: 5, July: 6,
    August: 7, September: 8, October: 9, November: 10, December: 11 };
  const FIRST_TO = { '1': 3, '2': 3, '3': 4, '4': 4, 'QF': 5, 'SF': 6, 'F': 7 };

  // Teilt Text an einem Trenner, aber nicht innerhalb von [[...]] oder {{...}}
  function splitTop(str, sep) {
    const out = []; let depthL = 0, depthT = 0, cur = '';
    for (let i = 0; i < str.length; i++) {
      const two = str.substr(i, 2);
      if (two === '[[') { depthL++; cur += two; i++; continue; }
      if (two === ']]') { depthL = Math.max(0, depthL - 1); cur += two; i++; continue; }
      if (two === '{{') { depthT++; cur += two; i++; continue; }
      if (two === '}}') { depthT = Math.max(0, depthT - 1); cur += two; i++; continue; }
      if (depthL === 0 && depthT === 0 && str.substr(i, sep.length) === sep) {
        out.push(cur); cur = ''; i += sep.length - 1; continue;
      }
      cur += str[i];
    }
    out.push(cur);
    return out;
  }

  // Entfernt Zell-Attribute wie rowspan="4" | oder style="..." |
  function cellContent(c) {
    const parts = splitTop(c, '|');
    if (parts.length > 1 && /^\s*(rowspan|colspan|style|align|class|width|bgcolor)\b[^\[{]*$/i.test(parts[0])) {
      return parts.slice(1).join('|').trim();
    }
    return c.trim();
  }

  function cleanName(s) {
    return s
      .replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')
      .replace(/'''/g, '').replace(/''/g, '')
      .replace(/<ref[^>]*\/>/g, '').replace(/<ref[^>]*>.*?<\/ref>/g, '')
      .replace(/\{\{[^}]*\}\}/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  function parsePlayer(cell) {
    const raw = cellContent(cell);
    const bold = /'''/.test(raw);
    // Spieler als Vorlage, z. B. {{PDCFlag|Luke Littler|avg=102.10}}, {{flagathlete|[[Luke Littler]]|ENG}}, {{dts|...}}
    const tpl = raw.match(/\{\{\s*(PDCFlag|flagathlete|flagicon athlete|fbaicon|nowrap)\s*\|([^{}]*)\}\}/i);
    if (tpl && !/^\s*\{\{\s*flagicon\s*\|/i.test(raw)) {
      const t = tpl[1].toLowerCase();
      if (t === 'pdcflag') {
        const f = parsePDCFlag(tpl[0]);
        const after = raw.slice(raw.indexOf(tpl[0]) + tpl[0].length).match(/(\d{2,3}\.\d{1,2})/);
        if (f.name) return { name: f.name, avg: f.avg || (after ? parseFloat(after[1]) : null), bold };
      } else {
        const first = tpl[2].split('|')[0];
        const nm = cleanName(first);
        const rest = raw.replace(tpl[0], ' ');
        const am = rest.match(/(\d{2,3}\.\d{1,2})/);
        if (nm) return { name: nm, avg: am ? parseFloat(am[1]) : null, bold };
      }
    }
    const avgM = raw.match(/(\d{2,3}\.\d{1,2})\s*$/);
    const avg = avgM ? parseFloat(avgM[1]) : null;
    const name = cleanName(avgM ? raw.slice(0, avgM.index) : raw);
    return { name: name || null, avg, bold };
  }

  function parseDartScore(cell) {
    const m = cell.match(/\{\{\s*(?:dart ?score|score)\s*\|\s*(\d+)\s*\|\s*(\d+)/i);
    if (m) return [parseInt(m[1], 10), parseInt(m[2], 10)];
    // schlichte Schreibweise: '''3''' – 1  oder  3–2
    const plain = cellContent(cell).replace(/'''|''/g, '').replace(/&ndash;|&#8211;|\{\{\s*ndash\s*\}\}/gi, '–').trim();
    const p = plain.match(/^(\d{1,2})\s*[–\-:]\s*(\d{1,2})$/);
    return p ? [parseInt(p[1], 10), parseInt(p[2], 10)] : null;
  }

  function parseSchedule(wt) {
    const start = wt.indexOf('==Schedule==');
    if (start < 0) return [];
    let end = wt.indexOf('\n==', start + 12);
    while (end > -1 && wt[end + 3] === '=') end = wt.indexOf('\n==', end + 3);
    const s = wt.slice(start, end > -1 ? end : undefined);

    const matches = [];
    const dayRe = /\{\{hidden begin[^}]*?title=\s*\w+,\s*(\d{1,2})\s+(\w+)\s+(\d{4})\s*\}\}([\s\S]*?)\{\{hidden end\}\}/g;
    let dm;
    while ((dm = dayRe.exec(s))) {
      const day = +dm[1], mon = MONTHS[dm[2]], year = +dm[3];
      const tables = dm[4].split(/\n\{\|/).slice(1);
      for (const t of tables) {
        const cap = t.match(/\|\+\s*'''\s*(Afternoon|Evening|Morning)\s+session\s*\((\d{1,2}):(\d{2})/i);
        const session = cap ? cap[1].toLowerCase() : 'evening';
        const hh = cap ? +cap[2] : 19, mm = cap ? +cap[3] : 0;
        const startUtc = Date.UTC(year, mon, day, hh, mm); // GMT = UTC
        const body = t.split(/\n\|\}/)[0];
        const rows = body.split(/\n\|-/).slice(1);
        let round = null;
        for (let row of rows) {
          row = row.replace(/^[^\n]*\n/, '').trim();
          if (!row.startsWith('|')) continue;
          const cells = splitTop(row.replace(/^\|/, '').replace(/\n/g, ' '), '||');
          if (cells.length < 3) continue;
          const no = parseInt(cleanName(cellContent(cells[0])), 10);
          if (isNaN(no)) continue;
          let idx = 1;
          const maybeRound = cellContent(cells[1]).replace(/'''/g, '').trim();
          if (/^(\d|QF|SF|F)$/.test(maybeRound)) { round = maybeRound; idx = 2; }
          const p1 = parsePlayer(cells[idx] || '');
          const score = parseDartScore(cells[idx + 1] || '');
          const p2 = parsePlayer(cells[idx + 2] || '');
          const sets = [];
          for (let k = idx + 3; k < cells.length; k++) {
            const d = parseDartScore(cells[k]);
            if (d) sets.push(d);
          }
          const target = FIRST_TO[round] || 3;
          let status = 'upcoming';
          let winner = null;
          if (score && (score[0] >= target || score[1] >= target)) {
            status = 'finished'; winner = score[0] > score[1] ? 1 : 2;
          } else if (p1.bold && !p2.bold && score) { status = 'finished'; winner = 1; }
          else if (p2.bold && !p1.bold && score) { status = 'finished'; winner = 2; }
          else if (score || sets.length) status = 'live';
          matches.push({
            no, round, session, start: startUtc, firstTo: target,
            p1: { name: p1.name, avg: p1.avg }, p2: { name: p2.name, avg: p2.avg },
            score: score || (sets.length ? countSets(sets) : null), sets, status, winner
          });
        }
      }
    }
    matches.sort((a, b) => a.start - b.start || a.no - b.no);
    return matches;
  }

  function countSets(sets) {
    let a = 0, b = 0;
    for (const [x, y] of sets) { if (x >= 3 && x > y) a++; else if (y >= 3 && y > x) b++; }
    return [a, b];
  }

  function parsePDCFlag(v) {
    const m = v.match(/\{\{\s*PDCFlag\s*\|([^}]*)\}\}/i);
    if (!m) return { name: cleanName(v) || null, avg: null, flag: null };
    const parts = m[1].split('|');
    let name = null, avg = null, flag = null;
    for (const p of parts) {
      const kv = p.match(/^\s*(\w+)\s*=\s*(.*)$/);
      if (kv) {
        if (kv[1] === 'avg') avg = parseFloat(kv[2]) || null;
        else if (kv[1] === 'txt') name = kv[2].trim() || name;
        else if (kv[1] === 'flag') flag = kv[2].trim() || null;
      } else if (p.trim() && !name) name = p.trim();
    }
    return { name: name ? cleanName(name) : null, avg, flag };
  }

  function parseBracketBlock(block) {
    const rounds = {};
    const re = /\|[ \t]*RD(\d)-(seed|team|score)0*(\d+)[ \t]*=[ \t]*([^\n]*)/g;
    let m;
    while ((m = re.exec(block))) {
      const r = +m[1], slot = +m[3], key = m[2];
      rounds[r] = rounds[r] || {};
      rounds[r][slot] = rounds[r][slot] || {};
      let v = m[4].trim();
      if (key === 'team') Object.assign(rounds[r][slot], parsePDCFlag(v));
      else if (key === 'seed') rounds[r][slot].seed = v.replace(/&nbsp;/g, '').trim() || null;
      else rounds[r][slot].score = v === '' ? null : (parseInt(v, 10));
    }
    // in Paarungen umwandeln
    const out = [];
    Object.keys(rounds).sort().forEach(r => {
      const slots = rounds[r];
      const n = Math.max(...Object.keys(slots).map(Number));
      const pairs = [];
      for (let i = 1; i <= n; i += 2) {
        const a = slots[i] || {}, b = slots[i + 1] || {};
        const clean = x => ({ name: x.name || null, seed: x.seed || null, avg: x.avg || null,
          score: Number.isFinite(x.score) ? x.score : null, flag: x.flag || null });
        pairs.push([clean(a), clean(b)]);
      }
      out.push(pairs);
    });
    return out;
  }

  function parseBracket(wt) {
    const sections = [];
    const secRe = /====\s*Section\s*(\d)\s*====([\s\S]*?)(?=\n===|$)/g;
    let m;
    while ((m = secRe.exec(wt))) sections[+m[1] - 1] = parseBracketBlock(m[2]);
    let finals = [];
    const f = wt.match(/===\s*Finals\s*===([\s\S]*?)(?=\n===[^=])/);
    if (f) finals = parseBracketBlock(f[1]);
    return { sections, finals };
  }

  function parse(wt) {
    const matches = parseSchedule(wt);
    const bracket = parseBracket(wt);
    const seeds = {};
    bracket.sections.forEach(sec => (sec[0] || []).forEach(pair => pair.forEach(p => {
      if (p.name && p.seed) seeds[p.name] = p.seed;
    })));
    return { matches, bracket, seeds };
  }

  /* ================= Allgemeine Turniere (nicht nur WM) ================= */

  const MON = Object.assign({}, MONTHS, { Jan: 0, Feb: 1, Mar: 2, Apr: 3, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Sept: 8, Oct: 9, Nov: 10, Dec: 11 });

  // Findet alle Turnierbaum-Vorlagen ({{32TeamBracket …}} oder {{#invoke:bracket|16TeamBracket …}}) samt Position
  function bracketBlocks(wt) {
    const out = [];
    const re = /\{\{\s*(?:#invoke:\s*bracket\s*\|\s*)?(\d+)(?:Team|Round)Bracket[\w-]*/gi;
    let m;
    while ((m = re.exec(wt))) {
      let depth = 0, i = m.index;
      for (; i < wt.length - 1; i++) {
        if (wt[i] === '{' && wt[i + 1] === '{') { depth++; i++; }
        else if (wt[i] === '}' && wt[i + 1] === '}') { depth--; i++; if (depth === 0) break; }
      }
      out.push({ size: +m[1], start: m.index, end: i + 1, text: wt.slice(m.index, i + 1) });
      re.lastIndex = i + 1;
    }
    return out;
  }

  function roundKey(name, idx, total) {
    const n = name.toLowerCase();
    if (/prelim/.test(n)) return 'P';
    if (/quarter/.test(n)) return 'QF';
    if (/semi/.test(n)) return 'SF';
    if (/^final$|^the final$/.test(n.trim())) return 'F';
    const w = { first: '1', second: '2', third: '3', fourth: '4', fifth: '5' };
    for (const k in w) if (n.indexOf(k) === 0) return w[k];
    if (/last 16/.test(n)) return 'L16';
    if (/last 32/.test(n)) return 'L32';
    return idx === total - 1 ? 'F' : 'R' + (idx + 1);
  }

  // „'''First round''' ''(best of 19 legs)''<br>18–20 July“ → Name, Modus, Tage
  function parseRoundHeader(raw, idx, total, ctx) {
    const txt = raw.replace(/\{\{\s*nowrap\s*\|\s*(?:1\s*=)?/i, '').replace(/<br\s*\/?>/gi, '\n')
      .replace(/'''|''/g, '').replace(/\}\}\s*$/, '').replace(/&nbsp;/g, ' ');
    const lines = txt.split('\n').map(s => s.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2').trim()).filter(Boolean);
    const name = (lines[0] || '').replace(/\(best of[^)]*\)/i, '').trim();
    const bo = txt.match(/best of (\d+)\s*(sets|legs)/i);
    const bestOf = bo ? +bo[1] : null, unit = bo ? bo[2].toLowerCase() : null;
    let from = null, to = null;
    const dl = lines.slice(1).concat(lines[0]).join(' ');
    const dm = dl.match(/(\d{1,2})(?:\s+([A-Z][a-z]+))?\s*[–-]\s*(\d{1,2})\s+([A-Z][a-z]+)/) || dl.match(/(\d{1,2})\s+([A-Z][a-z]+)/);
    if (dm) {
      const mk = (d, mon) => {
        const mo = MON[mon]; if (mo == null) return null;
        let y = ctx.year; if (ctx.startMonth === 11 && mo < 6) y += 1;
        return Date.UTC(y, mo, +d);
      };
      if (dm[4]) { from = mk(dm[1], dm[2] || dm[4]); to = mk(dm[3], dm[4]); }
      else { from = to = mk(dm[1], dm[2]); }
    }
    return { key: roundKey(name, idx, total), name, bestOf, unit, firstTo: bestOf ? Math.ceil(bestOf / 2) : null, from, to };
  }

  function parseGenericBlock(text, ctx) {
    const heads = {};
    const hr = /\|\s*RD(\d)\s*=\s*([^\n]*)/g; let h;
    while ((h = hr.exec(text))) heads[+h[1]] = h[2];
    const rounds = parseBracketBlock(text);
    return rounds.map((pairs, i) => Object.assign(parseRoundHeader(heads[i + 1] || '', i, rounds.length, ctx), { pairs }));
  }

  // Liest eine beliebige Turnierseite. ev: {year, startMonth, night (Premier-League-Abend, z. B. 'Night 3' oder 'Finals')}
  function parseEvent(wt, ev) {
    ev = ev || {};
    const isWM = ev.wm != null ? ev.wm : /World Darts Championship/i.test(ev.page || '') || /\bWorld Darts Championship\b/.test((wt.match(/^[^\n]*\n/) || [''])[0]);
    if (isWM && /====\s*Section\s*1\s*====/.test(wt)) {
      const d = parse(wt);
      d.mode = 'wm';
      return d;
    }
    const ctx = { year: ev.year || new Date().getUTCFullYear(), startMonth: ev.startMonth ?? 0 };
    let blocks = bracketBlocks(wt);
    let chosen = null;
    if (ev.night && /final/i.test(ev.night)) {
      // Finals Night: Halbfinale + Finale (Baum mit 4 Spielern), der letzte auf der Seite
      chosen = blocks.filter(b => b.size === 4).pop() || null;
    } else if (ev.night) {
      // Abschnitt „=== 5 February – Night 1 ===“ bzw. „Finals“
      const isFin = /final/i.test(ev.night);
      const hre = isFin ? /\n==+\s*([^=\n]*Finals?[^=\n]*)==+/gi : new RegExp('\\n==+\\s*(\\d{1,2}\\s+[A-Z][a-z]+\\s*[–-]\\s*' + ev.night.replace(/\s+/g, '\\s*') + '\\b[^=\\n]*)==+', 'gi');
      let hm, pos = -1;
      while ((hm = hre.exec(wt))) { pos = hm.index; if (!isFin) break; }
      if (pos >= 0) {
        const next = wt.slice(pos + 5).search(/\n==[^=]|\n===[^=]/);
        const endPos = next < 0 ? wt.length : pos + 5 + next;
        chosen = blocks.find(b => b.start > pos && b.start < endPos) || null;
      }
    }
    if (!chosen && blocks.length && !ev.night) {
      // Hauptfeld = Baum mit den meisten Spielern
      chosen = blocks.slice().sort((a, b) => (b.size - a.size) || (b.text.length - a.text.length))[0];
    }
    const rounds = chosen ? parseGenericBlock(chosen.text, ctx) : [];
    if (ev.night) rounds.forEach(r => { if (!r.bestOf) { r.bestOf = 11; r.unit = 'legs'; r.firstTo = 6; } });
    const seeds = {};
    (rounds[0] ? rounds[0].pairs : []).forEach(pr => pr.forEach(p => { if (p.name && p.seed) seeds[p.name] = p.seed; }));
    return { mode: 'bracket', rounds, seeds, matches: [] };
  }

  /* Turnierkalender aus „2027 in darts“ */
  function parseCalDate(str, year) {
    const parts = str.split(/\s*[–-]\s*/);
    const a = parts[0].match(/([A-Z][a-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?/);
    if (!a) return null;
    const y1 = a[3] ? +a[3] : year;
    const start = Date.UTC(y1, MON[a[1]], +a[2]);
    let end = start;
    if (parts[1]) {
      const b = parts[1].match(/^(?:([A-Z][a-z]+)\s+)?(\d{1,2})(?:,\s*(\d{4}))?/);
      if (b) {
        const mo = b[1] ? MON[b[1]] : MON[a[1]];
        const y2 = b[3] ? +b[3] : year;
        end = Date.UTC(y2, mo, +b[2]);
      }
    }
    return { start, end };
  }

  function parseCalendar(wt, year) {
    const pdcEnd = wt.search(/\n==\s*\[\[World Darts Federation/);
    const pdc = pdcEnd > 0 ? wt.slice(0, pdcEnd) : wt;
    const events = [];
    const majorsStart = pdc.search(/===\s*Major events\s*===/);
    const majorsEnd = pdc.search(/====\s*\[\[Premier League Darts/);
    const majors = majorsStart >= 0 ? pdc.slice(majorsStart, majorsEnd > majorsStart ? majorsEnd : undefined) : '';
    const lr = /^\*\s*([^:\n]+?):\s*\[\[([^\]|]+)\|([^\]]+)\]\](?:\s*in\s*\{\{\s*Flag icon\s*\|([^}]+)\}\}\s*\[\[(?:[^\]|]*\|)?([^\]]+)\]\])?/gm;
    let m;
    while ((m = lr.exec(majors))) {
      const d = parseCalDate(m[1], year); if (!d) continue;
      events.push({ page: m[2].trim(), name: m[3].trim(), country: m[4] ? m[4].trim() : null, city: m[5] ? m[5].trim() : null, start: d.start, end: d.end, type: /Premier League/i.test(m[3]) ? 'pl' : 'major' });
    }
    // Premier-League-Abende
    const plPage = (events.find(e => e.type === 'pl') || {}).page || (year + ' Premier League Darts');
    const nr = /^\*\s*([A-Z][a-z]+\s+\d{1,2}):\s*Premier League\s*[-–]\s*(Night\s*\d+|Finals?)[^\n]*?in\s*\{\{\s*Flag icon\s*\|([^}]+)\}\}\s*\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/gm;
    const nights = [];
    while ((m = nr.exec(pdc))) {
      const d = parseCalDate(m[1], year); if (!d) continue;
      nights.push({ page: plPage, name: 'Premier League', night: m[2].replace(/\s+/, ' '), country: m[3].trim(), city: m[4].trim(), start: d.start, end: d.start, type: 'plnight' });
    }
    return { events, nights };
  }

  global.TrebleParser = { parse, parseSchedule, parseBracket, parseEvent, parseCalendar, bracketBlocks };
})(typeof window !== 'undefined' ? window : globalThis);
