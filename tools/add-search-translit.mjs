// Adds the automatic Latin transliteration of every song to its `search_text` in data/songs.db, so a song can be found
// by typing it in English letters, and marks the file as library revision 1 (the app then offers it to users whose
// library is older). Run once on a library that has not been through it:
//   node tools/add-search-translit.mjs
// It uses the same engine as the app, and the editor does the same for songs saved later.
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { transliterate, supports } from '../src/js/vendor/transliterationkit/index.js';

const REV = 1;
const db = new URL('../data/songs.db', import.meta.url).pathname;
const sql = (query) => execFileSync('sqlite3', ['-json', db, query], { maxBuffer: 1 << 28 }).toString().trim();

if (Number(JSON.parse(sql('PRAGMA application_id;'))[0].application_id) >= REV) {
  console.error(`songs.db is already at revision ${REV}; restore the original file to run this again.`);
  process.exit(1);
}

const rows = JSON.parse(sql('SELECT id, lang, search_text FROM songs'));
const quote = (s) => `'${s.replaceAll("'", "''")}'`;
const out = ['BEGIN;'];
let changed = 0;
for (const { id, lang, search_text } of rows) {
  if (!search_text || !supports(lang)) continue;
  // Only lines in the song's own script gain a Latin version (a hand-written `~` line is already Latin).
  const latin = search_text.split('\n').filter(Boolean).map((l) => [l, transliterate(l, lang)]).filter(([l, t]) => t !== l).map(([, t]) => t);
  if (!latin.length) continue;
  out.push(`UPDATE songs SET search_text = ${quote(`${search_text}\n\n${latin.join('\n')}`)} WHERE id = ${id};`);
  changed++;
}
// The index check runs before COMMIT, so a bad index rolls everything back (-bail stops at the first error).
out.push("INSERT INTO songs_fts(songs_fts) VALUES('optimize');", "INSERT INTO songs_fts(songs_fts) VALUES('integrity-check');", `PRAGMA application_id = ${REV};`, 'COMMIT;', 'VACUUM;');
const file = join(mkdtempSync(join(tmpdir(), 'songs-translit-')), 'update.sql');
writeFileSync(file, out.join('\n'));
execFileSync('sqlite3', ['-bail', db, '.dbconfig trusted_schema on', `.read ${file}`], { stdio: ['ignore', 'ignore', 'inherit'] });
console.log(`Added transliteration to ${changed} of ${rows.length} songs.`);
