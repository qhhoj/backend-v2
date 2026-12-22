import { plainText } from './plain-text';

describe('plainText', () => {
  it.each([
    ['marks', '**WA** on _test_ ~~3~~ with `a[i]`', 'WA on test 3 with a[i]'],
    ['blocks', '## Lỗi\n\n- một\n- hai\n\n> trích\n\n---', 'Lỗi một hai trích'],
    [
      'links and images',
      '[bài này](/problem/a) ![ảnh lỗi](/m/a.png) <https://a.vn/x>',
      'bài này ảnh lỗi https://a.vn/x',
    ],
    ['line breaks', 'một\nhai  \nba\n\nbốn', 'một hai ba bốn'],
    ['a table', '|a|b|\n|-|-|\n|1|2|', 'a b 1 2'],
    ['code, as written', '```cpp\nif (a < b)\n  **p;\n```', 'if (a < b) **p;'],
    ['formulas, as written', 'với $n \\le 10^5$', 'với n \\le 10^5'],
    ['a mention', '[user:lan] ơi', 'lan ơi'],
    ['a spoiler', '>! đáp án là *5*', 'đáp án là 5'],
    ['escapes and entities', '\\*a\\* &lt; b &amp; c', '*a* < b & c'],
    ['HTML, which this style shows', '<b>đậm</b>', '<b>đậm</b>'],
    ['text without markup', '2 * 3 = 6, a_b_c', '2 * 3 = 6, a_b_c'],
    ['nothing', '![](/m/a.png)', ''],
  ])('reads %s', (_what, markdown, text) => {
    expect(plainText(markdown)).toBe(text);
  });
});
