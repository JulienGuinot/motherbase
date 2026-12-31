import { expect, it } from 'vitest';
import { toCSV } from './export';

it('keeps a spreadsheet from running what a user typed', () => {
  const names = ['=HYPERLINK("x")', '@sum', '+cmd|x', '-2+A1', 'ann'];
  expect(toCSV(['name'], names.map(name => ({ name }))).split('\n').slice(1)).toEqual([
    `"'=HYPERLINK(""x"")"`, "'@sum", "'+cmd|x", "'-2+A1", 'ann',
  ]);
});

it('leaves numbers, phone numbers and times as they are', () => {
  expect(toCSV(['n'], [{ n: -5 }, { n: -1e-7 }, { n: '+33 6 12' }, { n: '-01:30' }]).split('\n').slice(1)).toEqual([
    '-5', '-1e-7', '+33 6 12', '-01:30',
  ]);
});
