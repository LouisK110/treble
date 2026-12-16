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
    const avgM = raw.match(/(\d{2,3}\.\d{1,2})\s*$/);
    const avg = avgM ? parseFloat(avgM[1]) : null;
    const name = cleanName(avgM ? raw.slice(0, avgM.index) : raw);
    return { name: name || null, avg, bold };
  }

  function parseDartScore(cell) {
    const m = cell.match(/\{\{\s*dart score\s*\|\s*(\d+)\s*\|\s*(\d+)/i);
    return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : null;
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

  global.TrebleParser = { parse, parseSchedule, parseBracket };
})(typeof window !== 'undefined' ? window : globalThis);
