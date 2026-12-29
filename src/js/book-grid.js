// What the Bible's book grid shows for a book: a short name and the color of its group.

// Books in the usual groups, by USFM code. Revelation shares the color of the prophets; other books have none.
const GROUPS = {
  law: 'GEN EXO LEV NUM DEU',
  history: 'JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST ACT',
  poetry: 'JOB PSA PRO ECC SNG',
  major: 'ISA JER LAM EZK DAN REV',
  minor: 'HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL',
  gospel: 'MAT MRK LUK JHN',
  paul: 'ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI 2TI TIT PHM',
  letter: 'HEB JAS 1PE 2PE 1JN 2JN 3JN JUD',
};
const groupByBook = new Map(Object.entries(GROUPS).flatMap(([group, codes]) => codes.split(' ').map((code) => [code, group])));
export const bookGroup = (usfm) => groupByBook.get(usfm) ?? '';

const NEW_TESTAMENT = new Set(['MAT', 'MRK', 'LUK', 'JHN', 'ACT', 'REV', ...`${GROUPS.paul} ${GROUPS.letter}`.split(' ')]);

// The books that open a testament in `codes`, each with its heading: the first Old and the first New Testament book.
export function testamentHeads(codes) {
  const heads = [['Old Testament', codes.find((c) => !NEW_TESTAMENT.has(c))], ['New Testament', codes.find((c) => NEW_TESTAMENT.has(c))]];
  return new Map(heads.filter(([, code]) => code).map(([title, code]) => [code, title]));
}

const segmenter = new Intl.Segmenter();

// Short names for a whole book list, in order: the number, if any, and the first three letters (graphemes, so a
// conjunct is never cut). Names that would look alike get more letters ("Judg" and "Jude").
export function shortNames(names) {
  const parts = names.map((name) => {
    const [, number = '', rest] = name.match(/^(\p{N}+\.?\s*)?(.*)$/su);
    return { number: number.trim(), letters: [...segmenter.segment(rest)].map((s) => s.segment) };
  });
  const cut = (p, n) => `${p.number ? `${p.number} ` : ''}${p.letters.slice(0, n).join('').trim()}`;
  return parts.map((p) => {
    let n = 3;
    while (n < p.letters.length && parts.some((q) => q !== p && cut(q, n) === cut(p, n))) n++;
    return cut(p, n);
  });
}
