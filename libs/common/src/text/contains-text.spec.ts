import { containsText } from './contains-text';

const finds = (typed: string, stored: string) =>
  containsText(typed).test(stored);

describe('containsText', () => {
  it('finds accented letters from plain input', () => {
    expect(finds('xep', 'Xếp hàng')).toBe(true);
    expect(finds('luc giac', 'Đại Sảnh Lục Giác')).toBe(true);
    expect(finds('dai', 'ĐẠI SẢNH')).toBe(true);
  });
  it('finds plain text from accented input', () => {
    expect(finds('Xếp', 'xep hang')).toBe(true);
    expect(finds('đại', 'DAI')).toBe(true);
  });
  it('finds a text whichever way both sides store their accents', () => {
    for (const typed of ['xep', 'xếp', 'hàng', 'hang', 'Đại', 'sanh', 'xếp h'])
      for (const typedForm of ['NFC', 'NFD'])
        for (const storedForm of ['NFC', 'NFD'])
          expect(
            finds(
              typed.normalize(typedForm),
              'Xếp hàng, Đại Sảnh'.normalize(storedForm),
            ),
          ).toBe(true);
    expect(finds('xem', 'Xếp hàng'.normalize('NFD'))).toBe(false);
  });
  it('finds what was typed in any other language', () => {
    for (const text of ['España', 'Müller', 'Привет', '한국어', 'ที่นี่', '😀'])
      for (const stored of [text, text.toUpperCase()])
        expect(finds(text, stored)).toBe(true);
    expect(finds('España', 'España'.normalize('NFD'))).toBe(true);
  });
  it('answers at once for a long row of marks', () => {
    const marks = (count: number) => '\u0301'.repeat(count);
    expect(finds(`a${marks(60)}`, `a${marks(50)}`)).toBe(true);
  });
  it('finds a part of a code', () => {
    expect(finds('hexagon', 'qhh_hexagonhall')).toBe(true);
    expect(finds('qhh_xep', 'qhh_xepbiv2')).toBe(true);
  });
  it('does not find other text', () => {
    expect(finds('xep', 'xe bus')).toBe(false);
    expect(finds('a', 'b')).toBe(false);
  });
  it('reads every character literally', () => {
    expect(finds('c++', 'C++ tricks')).toBe(true);
    expect(finds('a(', 'a(b')).toBe(true);
    for (const typed of ['.*', '^a', 'a$', '[a-c]', 'a|b', '\\w', '-'])
      expect(finds(typed, 'abc')).toBe(false);
    for (const typed of ['^', ']', '\\', '-', '/', '{2}'])
      expect(finds(typed, `x${typed}y`)).toBe(true);
  });
});
