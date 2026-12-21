// Meeting-agenda watcher for The Weber County Hive (runs by itself every hour, see .github/workflows/meetings-watch.yml).
// Reads the boards in watch-boards.json, opens each board's page on the Utah Public Notice Website,
// and keeps one list of every notice (agenda, minutes, recording, other file) with the time we first saw it.
//   meetings-watch.json  every notice seen, newest first (kept 120 days)
//   meetings-new.json    only what showed up in the last 7 days, for the sweeps to read
// It only reads public pages. It never posts or sends anything.
import fs from "node:fs";

const BASE = "https://www.utah.gov";
const now = new Date();
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const clean = s => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function kindOf(name, label) {
  const t = (name + " " + label).toLowerCase();
  if (/audio|recording|\.m4a|\.mp3|\.mp4|\.wav|video/.test(t)) return "recording";
  if (/minute/.test(t)) return "minutes";
  if (/agenda/.test(t)) return "agenda";
  if (/packet|staff report/.test(t)) return "packet";
  return "file";
}

function parseBoard(html) {
  const out = [];
  const start = html.indexOf("Upcoming Notices");
  const body = start >= 0 ? html.slice(start) : html;
  for (const tr of body.split(/<tr\b/).slice(1)) {
    const a = tr.match(/href="(\/pmn\/sitemap\/notice\/(\d+)\.html)"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const tds = tr.split(/<td\b/).slice(1);
    const date = tds[1] ? clean(tds[1].replace(/^[^>]*>/, "").split("</td>")[0]) : "";
    const files = [];
    for (const f of tr.matchAll(/<a href="(\/pmn\/files\/[^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<\/li>)/g)) {
      const name = clean(f[2]), label = clean(f[3]).replace(/^\(|\)$/g, "");
      files.push({name, label, kind: kindOf(name, label), url: BASE + f[1]});
    }
    out.push({noticeId: a[2], title: clean(a[3]), eventDate: date, url: BASE + a[1], files});
  }
  return out;
}

const boards = readJSON("watch-boards.json", {boards: []}).boards;
const old = readJSON("meetings-watch.json", {items: []});
const seen = new Map((old.items || []).map(i => [i.noticeId, i]));
// First run: everything already posted counts as "already known", so the first list isn't hundreds of items long.
const firstRun = !(old.items || []).length;
const baseline = new Date(now.getTime() - 8 * 864e5).toISOString();
const errors = [];
let checked = 0;

for (const b of boards) {
  let html = "";
  for (let tryNo = 0; tryNo < 2 && !html; tryNo++) {
    try {
      const r = await fetch(`${BASE}/pmn/sitemap/publicbody/${b.id}.html`, {headers: {"User-Agent": "WeberCountyHive-meeting-watch (public records; github.com/Weber-County-Hive)"}});
      if (r.ok) html = await r.text(); else if (tryNo) errors.push(`${b.board}: HTTP ${r.status}`);
    } catch (e) { if (tryNo) errors.push(`${b.board}: ${e.message}`); }
    if (!html) await sleep(3000);
  }
  if (!html) continue;
  checked++;
  for (const n of parseBoard(html)) {
    const prev = seen.get(n.noticeId);
    const t = firstRun ? baseline : now.toISOString();
    const files = n.files.map(f => {
      const pf = prev && (prev.files || []).find(x => x.url === f.url);
      return {...f, firstSeen: pf ? pf.firstSeen : t};
    });
    seen.set(n.noticeId, {
      ...n, files, group: b.group, board: b.board, boardId: b.id,
      firstSeen: prev ? prev.firstSeen : t,
      changed: prev && (prev.title !== n.title || prev.eventDate !== n.eventDate) ? t : (prev && prev.changed) || null,
      lastSeen: t
    });
  }
  await sleep(700); // be gentle with the state site
}

const keepAfter = now.getTime() - 120 * 864e5;
const items = [...seen.values()].filter(i => Date.parse(i.lastSeen) >= keepAfter)
  .sort((a, b) => (b.firstSeen || "").localeCompare(a.firstSeen || ""));
const weekAgo = now.getTime() - 7 * 864e5;
const fresh = [];
for (const i of items) {
  const newNotice = Date.parse(i.firstSeen) >= weekAgo;
  const newFiles = i.files.filter(f => Date.parse(f.firstSeen) >= weekAgo);
  const moved = i.changed && Date.parse(i.changed) >= weekAgo;
  if (newNotice || newFiles.length || moved)
    fresh.push({group: i.group, board: i.board, title: i.title, eventDate: i.eventDate, url: i.url,
      what: [newNotice && "new notice", moved && "title or date changed", ...newFiles.map(f => "new " + f.kind)].filter(Boolean),
      newFiles, firstSeen: i.firstSeen});
}

const strip = o => JSON.stringify({...o, updated: null});
const outAll = {updated: now.toISOString(), boardsChecked: checked, boardsWatched: boards.length, errors, items};
const outNew = {updated: now.toISOString(), note: "What showed up on watched boards in the last 7 days. Newest first.", boardsChecked: checked, errors, items: fresh};
if (strip(outAll) !== strip(old)) fs.writeFileSync("meetings-watch.json", JSON.stringify(outAll, null, 1) + "\n");
fs.writeFileSync("meetings-new.json", JSON.stringify(outNew, null, 1) + "\n");
console.log(`checked ${checked}/${boards.length} boards, ${items.length} notices kept, ${fresh.length} new this week, ${errors.length} errors`);
