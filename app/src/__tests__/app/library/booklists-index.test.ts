import { describe, expect, it } from 'vitest';
import {
  buildBooklistIndex,
  filterBooklistBooks,
  getBooklistInitials,
  getBooklistLetter,
  INDEX_LETTERS,
  matchBooklistTitle,
  sortBooklistBooks,
} from '@/app/library/components/booklists/booklistIndex';

describe('booklist index letters', () => {
  it('lists A-Z plus the # bucket in order', () => {
    expect(INDEX_LETTERS).toHaveLength(27);
    expect(INDEX_LETTERS.slice(0, 26).join('')).toBe('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    expect(INDEX_LETTERS[26]).toBe('#');
  });

  it('maps ASCII Latin initials after trimming', () => {
    expect(getBooklistLetter('Dune')).toBe('D');
    expect(getBooklistLetter('dune')).toBe('D');
    expect(getBooklistLetter('  Ice')).toBe('I');
    expect(getBooklistLetter('\t ux \n')).toBe('U');
    expect(getBooklistLetter('V for Vendetta')).toBe('V');
  });

  it('falls back to # for empty, numeric, symbolic, emoji and kana titles', () => {
    expect(getBooklistLetter('')).toBe('#');
    expect(getBooklistLetter('   ')).toBe('#');
    expect(getBooklistLetter('1984')).toBe('#');
    expect(getBooklistLetter('- dash')).toBe('#');
    expect(getBooklistLetter('《三体》')).toBe('#');
    expect(getBooklistLetter('📚 Dune')).toBe('#');
    expect(getBooklistLetter('こんにちは')).toBe('#');
  });

  it('maps Han characters to pinyin initials', () => {
    const cases: Array<[string, string]> = [
      ['阿', 'A'],
      ['八', 'B'],
      ['春', 'C'],
      ['的', 'D'],
      ['二', 'E'],
      ['发', 'F'],
      ['国', 'G'],
      ['红', 'H'],
      ['基', 'J'],
      ['看', 'K'],
      ['两', 'L'],
      ['明', 'M'],
      ['你', 'N'],
      ['哦', 'O'],
      ['平', 'P'],
      ['七', 'Q'],
      ['人', 'R'],
      ['三', 'S'],
      ['天', 'T'],
      ['我', 'W'],
      ['西', 'X'],
      ['一', 'Y'],
      ['中', 'Z'],
    ];
    for (const [char, expected] of cases) {
      expect(getBooklistLetter(char)).toBe(expected);
    }
    expect(getBooklistLetter('  基督山伯爵')).toBe('J');
    expect(getBooklistLetter('　三体')).toBe('S');
  });
});

describe('getBooklistInitials', () => {
  it('extracts lowercase pinyin initials from Han titles', () => {
    expect(getBooklistInitials('基督山伯爵')).toBe('jdsbj');
    expect(getBooklistInitials('三体')).toBe('st');
  });

  it('keeps Latin letters and ignores spaces, punctuation, digits and emoji', () => {
    expect(getBooklistInitials('JavaScript 高级程序设计')).toBe('javascriptgjcxsj');
    expect(getBooklistInitials('  《Dune》 (1965) 沙丘 ')).toBe('dunesq');
    expect(getBooklistInitials('1984')).toBe('');
    expect(getBooklistInitials('📚')).toBe('');
    expect(getBooklistInitials('')).toBe('');
  });
});

describe('sortBooklistBooks', () => {
  it('sorts Latin titles alphabetically with numeric collation', () => {
    const books = [
      { title: 'Zebra' },
      { title: 'Book 10' },
      { title: 'Apple' },
      { title: 'Book 2' },
      { title: 'Dune' },
    ];
    expect(sortBooklistBooks(books).map((book) => book.title)).toEqual([
      'Apple',
      'Book 2',
      'Book 10',
      'Dune',
      'Zebra',
    ]);
  });

  it('sorts Han titles by pinyin', () => {
    const books = [
      { title: '中' },
      { title: '白' },
      { title: '爱' },
      { title: '八' },
      { title: '阿' },
    ];
    expect(sortBooklistBooks(books).map((book) => book.title)).toEqual([
      '阿',
      '爱',
      '八',
      '白',
      '中',
    ]);
  });

  it('places the # bucket after A-Z', () => {
    const books = [{ title: '1984' }, { title: '三体' }, { title: 'Apple' }, { title: '📚' }];
    const sorted = sortBooklistBooks(books);
    expect(sorted).toHaveLength(4);
    expect(sorted.slice(0, 2).map((book) => book.title)).toEqual(['Apple', '三体']);
    expect(sorted.slice(2).every((book) => getBooklistLetter(book.title) === '#')).toBe(true);
  });

  it('keeps equal titles in their original relative order', () => {
    const books = [
      { title: 'Dune', id: 1 },
      { title: 'Dune', id: 2 },
      { title: 'dune', id: 3 },
    ];
    expect(sortBooklistBooks(books).map((book) => book.id)).toEqual([1, 2, 3]);
  });

  it('does not mutate the input array', () => {
    const books = [{ title: 'Zebra' }, { title: 'Apple' }, { title: '三体' }];
    const original = books.map((book) => book.title);
    const sorted = sortBooklistBooks(books);
    expect(books.map((book) => book.title)).toEqual(original);
    expect(sorted).not.toBe(books);
    expect(sorted.map((book) => book.title)).toEqual(['Apple', '三体', 'Zebra']);
  });
});

describe('buildBooklistIndex', () => {
  it('returns 27 groups that count sorted books and track their start index', () => {
    const books = [
      { title: 'Apple' },
      { title: '阿' },
      { title: '三体' },
      { title: '1984' },
      { title: '三毛' },
    ];
    const groups = buildBooklistIndex(books);
    expect(groups).toHaveLength(27);
    expect(groups.map((group) => group.letter)).toEqual([...INDEX_LETTERS]);

    expect(groups.find((group) => group.letter === 'A')).toEqual({
      letter: 'A',
      startIndex: 0,
      count: 2,
      titles: ['Apple', '阿'],
    });
    expect(groups.find((group) => group.letter === 'S')).toEqual({
      letter: 'S',
      startIndex: 2,
      count: 2,
      titles: ['三体', '三毛'],
    });
    expect(groups.find((group) => group.letter === '#')).toEqual({
      letter: '#',
      startIndex: 3,
      count: 1,
      titles: ['1984'],
    });
    expect(groups.find((group) => group.letter === 'B')).toEqual({
      letter: 'B',
      startIndex: -1,
      count: 0,
      titles: [],
    });
  });

  it('returns all empty groups for an empty list', () => {
    const groups = buildBooklistIndex([]);
    expect(groups).toHaveLength(27);
    for (const group of groups) {
      expect(group.startIndex).toBe(-1);
      expect(group.count).toBe(0);
      expect(group.titles).toEqual([]);
    }
  });
});

describe('filterBooklistBooks and matchBooklistTitle', () => {
  it('matches titles by case-insensitive substring after trimming the query', () => {
    expect(matchBooklistTitle('Dune', 'dune')).toBe(true);
    expect(matchBooklistTitle('Dune', 'DU')).toBe(true);
    expect(matchBooklistTitle('Dune', ' DU ')).toBe(true);
    expect(matchBooklistTitle('Dune', 'une')).toBe(true);
    expect(matchBooklistTitle('Dune', 'ＤＵＮＥ')).toBe(true);
    expect(matchBooklistTitle('Dune', 'xyz')).toBe(false);
    expect(matchBooklistTitle('基督山伯爵', '基督')).toBe(true);
  });

  it('matches pinyin initials and initial substrings', () => {
    expect(matchBooklistTitle('基督山伯爵', 'jds')).toBe(true);
    expect(matchBooklistTitle('基督山伯爵', 'JDS')).toBe(true);
    expect(matchBooklistTitle('基督山伯爵', 'jdsbj')).toBe(true);
    expect(matchBooklistTitle('基督山伯爵', 'dsb')).toBe(true);
    expect(matchBooklistTitle('基督山伯爵', 'sbj')).toBe(true);
    expect(matchBooklistTitle('基督山伯爵', 'j-d-s')).toBe(true);
    expect(matchBooklistTitle('基督山伯爵', 'jdsx')).toBe(false);
  });

  it('returns [] for an empty or whitespace-only query', () => {
    const books = [{ title: 'Dune' }, { title: '三体' }];
    expect(filterBooklistBooks(books, '')).toEqual([]);
    expect(filterBooklistBooks(books, '   ')).toEqual([]);
    expect(matchBooklistTitle('Dune', '')).toBe(false);
    expect(matchBooklistTitle('Dune', '   ')).toBe(false);
  });

  it('returns matches in input order with their original indices', () => {
    const dune = { title: 'Dune' };
    const messiah = { title: 'Dune Messiah' };
    const books = [{ title: 'Zebra' }, dune, messiah, { title: '三体' }];
    expect(filterBooklistBooks(books, 'DU')).toEqual([
      { book: dune, index: 1 },
      { book: messiah, index: 2 },
    ]);
  });

  it('filters by pinyin initials and substring in mixed titles', () => {
    const books = [
      { title: 'Dune' },
      { title: '基督山伯爵' },
      { title: 'JavaScript 高级程序设计' },
      { title: '1984' },
      { title: '' },
    ];
    expect(filterBooklistBooks(books, 'jds').map((match) => match.index)).toEqual([1]);
    expect(filterBooklistBooks(books, 'j-d-s').map((match) => match.index)).toEqual([1]);
    expect(filterBooklistBooks(books, 'gjc').map((match) => match.index)).toEqual([2]);
    expect(filterBooklistBooks(books, '1984').map((match) => match.index)).toEqual([3]);
    expect(filterBooklistBooks(books, 'du').map((match) => match.index)).toEqual([0]);
  });

  it('handles empty titles, duplicates and unmatched queries', () => {
    const firstDune = { title: 'Dune' };
    const secondDune = { title: 'Dune' };
    const books = [{ title: '' }, firstDune, secondDune];
    expect(filterBooklistBooks(books, 'dune')).toEqual([
      { book: firstDune, index: 1 },
      { book: secondDune, index: 2 },
    ]);
    expect(filterBooklistBooks(books, 'nothing')).toEqual([]);
    expect(matchBooklistTitle('', 'dune')).toBe(false);
    expect(filterBooklistBooks([{ title: '' }], 'dune')).toEqual([]);
  });

  it('classifies boundary-floor Han characters under the right initial', () => {
    expect(getBooklistLetter('吖嗪')).toBe('A');
    expect(getBooklistLetter('咑哒')).toBe('D');
    expect(getBooklistLetter('拏管')).toBe('N');
    expect(getBooklistLetter('喔喔')).toBe('O');
    expect(getBooklistLetter('帀匝')).toBe('Z');
  });

  it('normalizes full-width and accented Latin titles for buckets and initials', () => {
    expect(getBooklistLetter('ＡＢＣ')).toBe('A');
    expect(getBooklistLetter('Émile')).toBe('E');
    expect(getBooklistInitials('Émile ＡＢＣ')).toBe('emileabc');
    expect(matchBooklistTitle('Émile', 'e')).toBe(true);
  });
});
