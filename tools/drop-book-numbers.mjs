// Deletes the unused `book_numbers` table (songbook numbers) and its indexes from data/songs.db, then compacts the file.
// The app drops the same table from users' own libraries when it opens them, so this only shrinks what ships. Run once:
//   node tools/drop-book-numbers.mjs
import { execFileSync } from 'node:child_process';

const db = new URL('../data/songs.db', import.meta.url).pathname;
const sql = (query) => execFileSync('sqlite3', [db, query], { maxBuffer: 1 << 28 }).toString().trim();

if (sql("SELECT count(*) FROM sqlite_master WHERE name = 'book_numbers'") === '0') {
  console.log('songs.db has no book_numbers table; nothing to do.');
  process.exit(0);
}
const rows = sql('SELECT count(*) FROM book_numbers');
sql('DROP TABLE book_numbers; VACUUM;'); // its indexes go with it
const left = sql("SELECT count(*) FROM sqlite_master WHERE name LIKE '%book_numbers%'");
if (left !== '0') throw new Error('book_numbers is still in the file');
console.log(`Dropped book_numbers (${rows} rows). songs.db now has ${sql('SELECT count(*) FROM songs')} songs.`);
