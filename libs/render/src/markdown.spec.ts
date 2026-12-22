import { renderMarkdown } from './markdown';
import { createMathBudget, mathInlineRule, renderMath } from './math';
import { RenderLimitError } from './render-limit.error';

const full = (text: string) => renderMarkdown(text, 'problem-full');
const KATEX_INLINE = /^<p>a <span class="katex">.*<\/span> b<\/p>\n$/s;

/**
 * Normal runs here take ~0.1s; a quadratic or lost-limit scan takes many
 * seconds. 5s (~50x) separates them and tolerates a slow shared runner.
 */
const CATASTROPHIC_MS = 5_000;
const timeOf = (action: () => void) => {
  const started = performance.now();
  try {
    action();
  } catch (error) {
    if (!(error instanceof RenderLimitError)) throw error;
  }
  return performance.now() - started;
};
const SIZE_STEP = 5;
const SAMPLES = 3;
/** Fastest of a few runs: noise (GC, CPU steal) only adds time, so the minimum is the closest to the real cost. */
const bestTimeOf = (action: () => void) =>
  Math.min(...Array.from({ length: SAMPLES }, () => timeOf(action)));
/**
 * Linear work grows ~5x for 5x the input and quadratic ~25x; 12 sits between
 * them. Each size is warmed up once and then timed by its best of 3 runs, so
 * one slow run cannot fail the check.
 */
const expectLinear = (render: (count: number) => string, count: number) => {
  timeOf(() => render(count));
  const small = bestTimeOf(() => render(count));
  const large = bestTimeOf(() => render(count * SIZE_STEP));
  expect(large / Math.max(small, 1)).toBeLessThan(12);
  expect(large).toBeLessThan(CATASTROPHIC_MS);
};

describe('renderMarkdown', () => {
  it('renders inline, display and tilde math with KaTeX', () => {
    expect(full('a $x^2$ b')).toMatch(KATEX_INLINE);
    expect(full('a $x^2$ b')).toContain(
      '<annotation encoding="application/x-tex">x^2</annotation>',
    );
    expect(full('a $$\\sum_i x_i$$ b')).toContain(
      '<span class="katex-display">',
    );
    expect(full('$$\n\\begin{pmatrix} 1 \\\\ 2 \\end{pmatrix}\n$$')).toContain(
      '<span class="katex-display">',
    );
    expect(full('a ~x_i~ b')).toMatch(KATEX_INLINE);
  });
  it('keeps money, escapes and code literal', () => {
    expect(full('cost $5 and $10 dollars')).toBe(
      '<p>cost $5 and $10 dollars</p>\n',
    );
    expect(full('esc \\$x\\$ y')).toBe('<p>esc $x$ y</p>\n');
    expect(full('`$x$` and $y$')).toMatch(
      /^<p><code>\$x\$<\/code> and <span class="katex">/,
    );
    expect(full('```cpp\nint $x = 1;\n```')).toBe(
      '<pre><code class="language-cpp">int $x = 1;\n</code></pre>\n',
    );
    expect(full('$ x$ and $x $')).toBe('<p>$ x$ and $x $</p>\n');
  });
  it('lets a code span win over a math span that would cross it', () => {
    expect(full('cost $5, see `$x$` here')).toBe(
      '<p>cost $5, see <code>$x$</code> here</p>\n',
    );
  });
  it('keeps strikethrough separate from tilde math', () => {
    expect(full('~~strike~~ and ~~a~b~~')).toBe(
      '<p><s>strike</s> and <s>a~b</s></p>\n',
    );
  });
  it('renders unknown macros as math-error spans with the raw TeX', () => {
    expect(full('p $\\foo$ q')).toBe(
      '<p>p <span class="math-error" title="KaTeX parse error: Undefined control sequence: \\foo at position 1: \\̲f̲o̲o̲">$\\foo$</span> q</p>\n',
    );
    expect(renderMath('\\href{javascript:alert(1)}{x}', false)).not.toMatch(
      /<a\b/,
    );
  });
  it('shifts headers by two, capped at h6, and wraps tables', () => {
    expect(full('# T\n\n###### six')).toBe('<h3>T</h3>\n<h6>six</h6>\n');
    expect(full('| a |\n|---|\n| 1 |')).toBe(
      '<div class="h-scrollable-table"><table class="table">\n<thead>\n<tr>\n<th>a</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>1</td>\n</tr>\n</tbody>\n</table></div>\n',
    );
    expect(full('<table><tr><td>raw</td></tr></table>')).toBe(
      '<div class="h-scrollable-table"><table class="table"><tr><td>raw</td></tr></table></div>',
    );
  });
  describe('display math over several lines', () => {
    const DISPLAY =
      /<span class="katex-display">.*?<\/annotation>.*?<\/math>/gs;
    /** The TeX sources of the display formulas and the HTML around them. */
    const shapeOf = (text: string) => {
      const html = full(text);
      const sources = [...html.matchAll(DISPLAY)].map(
        ([formula]) =>
          /<annotation encoding="application\/x-tex">(.*?)<\/annotation>/s.exec(
            formula,
          )![1],
      );
      const tags = [
        ...html.matchAll(/<\/?(?:p|h\d|ul|li|table|blockquote|hr|pre)\b/g),
      ].map(([tag]) => tag.slice(1));
      return { sources, tags: tags.join(' ') };
    };

    it.each([
      ['an equals sign alone', 'f(x)\n=\ny'],
      ['a dash alone', 'a\n-\nb'],
      ['a leading minus', 'a\n- b'],
      ['a leading plus', 'a\n+ b'],
      ['a table delimiter', 'a | b\n--|--'],
      ['a rule', 'a\n---\nb'],

      ['a numbered line', 'a =\n1. b'],
    ])('keeps a formula with %s in one piece', (_case, tex) => {
      expect(shapeOf(`$$\n${tex}\n$$`)).toEqual({
        sources: [`\n${tex}\n`],
        tags: 'p /p',
      });
    });
    it('keeps the text around a formula in its paragraph', () => {
      expect(shapeOf('Let\n$$\nf\n=\ny\n$$\nwhere y is\ngiven')).toEqual({
        sources: ['\nf\n=\ny\n'],
        tags: 'p /p',
      });
      expect(shapeOf('$$ a\n- b $$\n- item')).toEqual({
        sources: [' a\n- b '],
        tags: 'p /p ul li /li /ul',
      });
    });
    it('keeps a formula in its list item and in its quote', () => {
      expect(
        shapeOf('- x\n  $$\n  a\n  - b\n  $$\n- $$\n  c\n  =\n  d\n  $$'),
      ).toEqual({
        sources: ['\na\n- b\n', '\nc\n=\nd\n'],
        tags: 'ul li /li li /li /ul',
      });
      expect(shapeOf('> $$\n> a\n> - b\n> $$')).toEqual({
        sources: ['\na\n- b\n'],
        tags: 'blockquote p /p /blockquote',
      });
      expect(shapeOf('>! $$\n>! a\n>! - b\n>! $$')).toEqual({
        sources: ['\na\n- b\n'],
        tags: 'blockquote p /p /blockquote',
      });
    });
    it('renders two formulas in a row', () => {
      expect(shapeOf('$$\na\n- b\n$$\n$$\nc\n+ d\n$$').sources).toEqual([
        '\na\n- b\n',
        '\nc\n+ d\n',
      ]);
      expect(shapeOf('$$x$$\n\n$$\nc\n+ d\n$$')).toEqual({
        sources: ['x', '\nc\n+ d\n'],
        tags: 'p /p p /p',
      });
    });
    it('leaves an opening marker that never closes as text', () => {
      expect(full('$$\na\n- b\n\n# T')).toBe(
        '<p>$$\na</p>\n<ul>\n<li>b</li>\n</ul>\n<h3>T</h3>\n',
      );
      expect(shapeOf('$$\na\n- b\n\n$$x$$')).toEqual({
        sources: ['x'],
        tags: 'p /p ul li /li /ul p /p',
      });
      expect(shapeOf('- $$ a\n- b $$x$$')).toEqual({
        sources: ['x'],
        tags: 'ul li /li li /li /ul',
      });
    });
    it('leaves code blocks alone', () => {
      expect(full('```\n$$\na\n- b\n$$\n```')).toBe(
        '<pre><code>$$\na\n- b\n$$\n</code></pre>\n',
      );
      expect(full('    $$\n    a\n    $$')).toBe(
        '<pre><code>$$\na\n$$\n</code></pre>\n',
      );
    });
    it('scans many markers in linear time', () => {
      expectLinear((count) => full('$$\n- a\n'.repeat(count)), 200);
      expectLinear((count) => full('- $$ a\n'.repeat(count)), 2_000);
    });
  });
  it('closes a table wrapper only for the tables it wrapped', () => {
    expect(
      full(
        '<div class="note">\n<table border="1"><tr><td>1</td></tr></table>\nafter\n</div>',
      ),
    ).toBe(
      '<div class="note">\n<table border="1"><tr><td>1</td></tr></table>\nafter\n</div>',
    );
    expect(
      full(
        '<table><tr><td><table border="1"><tr><td>1</td></tr></table></td></tr></table>',
      ),
    ).toBe(
      '<div class="h-scrollable-table"><table class="table"><tr><td><table border="1"><tr><td>1</td></tr></table></td></tr></table></div>',
    );
  });
  it('renders spoilers as spoiler blockquotes', () => {
    expect(full('>! hidden\n>! more\n\n> quote')).toBe(
      '<blockquote class="spoiler">\n<p>hidden\nmore</p>\n</blockquote>\n<blockquote>\n<p>quote</p>\n</blockquote>\n',
    );
  });
  it('adds nofollow/_blank to non-fragment links and leaves raw anchors alone', () => {
    expect(
      full('[link](http://x.test) [foot](#a) <a href="http://y.test">raw</a>'),
    ).toBe(
      '<p><a href="http://x.test" rel="nofollow noopener" target="_blank">link</a> <a href="#a">foot</a> <a href="http://y.test">raw</a></p>\n',
    );
  });
  it('links user references', () => {
    expect(full('see [user:alice], [ruser:bob] and [user:bad name]')).toBe(
      '<p>see <a class="user-reference" href="/user/alice">alice</a>, <a class="user-reference user-rating" href="/user/bob">bob</a> and [user:bad name]</p>\n',
    );
  });
  it('keeps quotes, dashes and ellipses as written, like the old site', () => {
    expect(full('"quotes" \'single\' -- --- ... (c) +-')).toBe(
      "<p>&quot;quotes&quot; 'single' -- --- ... (c) +-</p>\n",
    );
  });
  it('reads hashes followed directly by text as a heading', () => {
    expect(full('##Input')).toBe('<h4>Input</h4>\n');
    expect(full('###Output###')).toBe('<h5>Output</h5>\n');
    expect(full('text\n##$n$')).toMatch(
      /^<p>text<\/p>\n<h4><span class="katex">.*<\/h4>\n$/s,
    );
    expect(full('    ##code')).toBe('<pre><code>##code\n</code></pre>\n');
    expect(full('####### seven')).toBe('<p>####### seven</p>\n');
  });
  it('reads a line-start #word as a heading, as the old site did, unless it is a preprocessor line', () => {
    expect(
      renderMarkdown('#include <bits/stdc++.h>\n#12 is the issue', 'problem'),
    ).toBe('<p>#include &lt;bits/stdc++.h&gt;</p>\n<h3>12 is the issue</h3>\n');
    expect(full('see #12 here')).toBe('<p>see #12 here</p>\n');
  });
  it('ends an HTML block at a column-0 code fence', () => {
    const html = renderMarkdown(
      '<details>\n<summary>h</summary>\n```c++\nint x;\n```\n</details>',
      'problem',
    );
    expect(html).toBe(
      '<details>\n<summary>h</summary>\n<pre><code class="language-c++">int x;\n</code></pre>\n</details>',
    );
  });
  it('leaves fence markers inside a code block alone', () => {
    expect(full('~~~\nx\n```\ny\n~~~')).toBe(
      '<pre><code>x\n```\ny\n</code></pre>\n',
    );
  });
  it('renders math in raw HTML blocks but not in their pre or code', () => {
    const table = full('<table><tr><td>$n$</td><td>~m~</td></tr></table>');
    expect(table.match(/<span class="katex">/g)).toHaveLength(2);
    const afterImage = full('<img src="a.png" />\n~x~ and $$y$$');
    expect(afterImage).toMatch(/^<img src="a.png" \/>\n<span class="katex">/);
    expect(afterImage).toContain('<span class="katex-display">');
    expect(full('<pre>$keep$ ~this~</pre>')).toBe('<pre>$keep$ ~this~</pre>');
    expect(full('<div><code>$a$</code> $b$</div>')).toMatch(
      /^<div><code>\$a\$<\/code> <span class="katex">/,
    );
    expect(full('<div>$a &lt; b$</div>')).toContain(
      '<annotation encoding="application/x-tex">a &lt; b</annotation>',
    );
    expect(full('<div>cost \\$5 and $10</div>')).toBe(
      '<div>cost \\$5 and $10</div>',
    );
  });
  it.each(['problem', 'blog', 'problem-full'] as const)(
    'never renders math inside a quoted attribute value (%s)',
    (style) => {
      const image = renderMarkdown('<img alt=">$x$" src="/a.png">', style);
      expect(image).not.toContain('katex');
      expect(image).toContain('src="/a.png"');
      const titled = renderMarkdown('<div title="a>b $x$ c">$y$</div>', style);
      expect(titled.match(/<span class="katex">/g)).toHaveLength(1);
      expect(titled).toContain(
        '<annotation encoding="application/x-tex">y</annotation>',
      );
    },
  );
  it.each(['problem', 'blog'] as const)(
    'sanitizes hostile HTML next to HTML-block math (%s)',
    (style) => {
      const html = renderMarkdown(
        '<div onclick="x()">$x$<script>alert(1)</script><img src="a.png" onerror="y()"> ~z~</div>',
        style,
      );
      expect(html.match(/<span class="katex">/g)).toHaveLength(2);
      expect(html).not.toMatch(/<script|onclick|onerror/);
    },
  );
  it('keeps text literal until the outermost literal element closes', () => {
    const html = full('<div><pre><code>$a$</code> $b$</pre> $c$</div>');
    expect(html).toMatch(
      /^<div><pre><code>\$a\$<\/code> \$b\$<\/pre> <span class="katex">/,
    );
    expect(html.match(/<span class="katex">/g)).toHaveLength(1);
  });
  it('renders math in raw HTML blocks of the blog style', () => {
    expect(renderMarkdown('<div>$x$</div>', 'blog')).toMatch(
      /^<div><span class="katex">.*<\/span><\/div>$/s,
    );
  });
  it('keeps a lone backtick run inside tilde math as TeX', () => {
    const html = full("~\\texttt{``}~quote~\\texttt{''}~");
    expect(html.match(/<span class="katex">/g)).toHaveLength(2);
    expect(full('~x `y~ z`')).toBe('<p>~x <code>y~ z</code></p>\n');
  });
  it('keeps raw HTML in problem-full and sanitizes it in problem/solution', () => {
    const raw =
      '<div style="color:red" onclick="x()">raw <script>1</script><b>html</b></div>';
    expect(full(raw)).toBe(raw);
    expect(renderMarkdown(raw, 'problem')).toBe(
      '<div style="color:red">raw <b>html</b></div>',
    );
    expect(renderMarkdown(raw, 'solution')).toBe(
      '<div style="color:red">raw <b>html</b></div>',
    );
  });
  it.each(['problem', 'solution'] as const)(
    'keeps %s author HTML in its own box: no fixed or sticky position, z-index, id or site class; formulas unchanged',
    (style) => {
      const raw =
        '<div id="app" class="fixed inset-0 z-50 table" style="position:fixed;z-index:99999;color:red">a</div>' +
        '<p style="position:-webkit-sticky">b</p><p style="position:relative;top:1px">c $x^2$</p>';
      const html = renderMarkdown(raw, style);
      expect(html).toMatch(
        /^<div class="user-fixed user-inset-0 user-z-50 table" style="color:red">a<\/div><p>b<\/p><p style="position:relative;top:1px">c <span class="katex">/,
      );
      expect(html).toContain(
        renderMarkdown('$x^2$', style).replace(/^<p>|<\/p>\n$/g, ''),
      );
    },
  );
  it.each(['problem', 'solution'] as const)(
    'keeps %s author HTML from taking a pinned position from an attribute',
    (style) => {
      const raw =
        '<div data="fixed" style="position:attr(data type(<custom-ident>));top:0;left:0;width:100vw;height:100vh">a</div>' +
        '<p><abbr title="sticky" style="position:attr(title type(<custom-ident>))">b</abbr></p>';
      expect(renderMarkdown(raw, style)).toBe(
        '<div data="fixed" style="top:0;left:0;width:100vw;height:100vh">a</div><p><abbr title="sticky">b</abbr></p>',
      );
    },
  );

  it('does not close a math span on an escaped dollar, but does after an even run of backslashes', () => {
    expect(full('a $x\\\\$ b')).toMatch(KATEX_INLINE);
  });
  it('lets tilde math keep inner spaces but not dollar math', () => {
    expect(full('a ~x \\leq 10 ~ b')).toMatch(KATEX_INLINE);
    expect(full('a ~ x ~ b')).toMatch(KATEX_INLINE);
    expect(full('a $x \\leq 10 $ b')).toBe('<p>a $x \\leq 10 $ b</p>\n');
  });
  it('keeps dollar math on one line and refuses empty spans', () => {
    expect(full('a $x\ny$ b')).not.toContain('katex');
    expect(full('a $$$$ b')).not.toContain('katex');
    expect(full('a $$x\ny$$ b')).toContain('<span class="katex-display">');
  });
  it('never reads a closing dollar past posMax', () => {
    const push = jest.fn();
    const state = {
      src: '$x$',
      pos: 0,
      posMax: 2,
      push,
    } as unknown as Parameters<typeof mathInlineRule>[0];
    expect(mathInlineRule(state, true)).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
  it('refuses a single-dollar span that ends after a space or before a digit', () => {
    expect(full('a $x $ b')).not.toContain('katex');
    expect(full('a $x$5 b')).not.toContain('katex');
  });
  it('lets display math end after a space or before a digit', () => {
    expect(full('a $$x $$ b')).toContain('<span class="katex-display">');
    expect(full('a $$x$$5 b')).toContain('<span class="katex-display">');
  });
  it('refuses any dollar span that contains a backtick', () => {
    expect(full('$a `b` c$')).not.toContain('katex');
    expect(full('$$a `b` c$$')).not.toContain('katex');
  });
  it('does not let a dollar span close beyond the enclosing link label', () => {
    expect(full('[a $x](u) $y$')).toContain(
      '<a href="u" rel="nofollow noopener" target="_blank">a $x</a>',
    );
  });
  it('catches every KaTeX failure into a truncated math-error span', () => {
    const nested = full(`$${'{'.repeat(20000)}${'}'.repeat(20000)}$`);
    const frac = full(`$${'\\frac{'.repeat(3000)}$`);
    for (const html of [nested, frac]) {
      expect(html).toContain('<span class="math-error"');
      expect(html.length).toBeLessThan(1000);
    }
    expect(renderMarkdown('$\\foo$', 'problem')).toContain(
      'title="KaTeX parse error: Undefined control sequence: \\foo',
    );
  });
  it('renders math input in linear time', () => {
    for (const unit of ['$a ', '$1 ']) {
      expectLinear((count) => full(unit.repeat(count)), 10000);
    }
  });
  describe('render budget', () => {
    const floods: Record<string, (count: number) => string> = {
      dollar: (count) => '$x$ '.repeat(count),
      frac: (count) => '$\\frac{a}{b}$ '.repeat(count),
    };
    it.each(Object.keys(floods))(
      'renders a %s formula flood in linear time under the output cap',
      (name) => {
        expectLinear((count) => full(floods[name](count)), 2000);
        const html = full(floods[name](14000));
        expect(Buffer.byteLength(html)).toBeLessThan(2 * 1024 * 1024);
        expect(html).toContain('class="katex"');
        expect(html.match(/Formula limit exceeded/g)).toHaveLength(1);
      },
    );
    it('replaces a formula longer than 4000 chars', () => {
      const cells = `$$\\begin{matrix}${'a&'.repeat(50000)}a\\end{matrix}$$`;
      const html = full(cells);
      expect(html).not.toContain('class="katex');
      expect(html).toContain('Formula limit exceeded');
      expect(html.length).toBeLessThan(1000);
    });
    it('stops rendering formulas past the total output size', () => {
      const html = full(
        '$x$ '.repeat(1900) + '$$\\begin{matrix}a\\end{matrix}$$',
      );
      expect(html).toContain('class="katex"');
      expect(
        renderMath('x', false, {
          ...createMathBudget(),
          outputBytes: 2 * 1024 * 1024,
        }),
      ).toContain('Formula limit exceeded');
    });
    it('keeps user-style HTML within a multiple of its source: formulas past the budget stay source, oversized markup is refused', () => {
      const fill = (unit: string, bytes: number) =>
        unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
      const formulas = fill('$\\frac{a}{b}$ ', 8192);
      const html = renderMarkdown(formulas, 'user');
      expect(Buffer.byteLength(html)).toBeLessThanOrEqual(320 * 1024);
      expect(html).toContain('class="katex"');
      expect(html).toContain('Formula limit exceeded');
      const wideTable = `${fill('|a', 2048)}|\n${fill('|-', 2048)}|\n${fill('|\n', 4092)}`;
      expect(() => renderMarkdown(wideTable, 'user')).toThrow(RenderLimitError);
      expect(renderMarkdown('$x^2$ and a short *note*', 'user')).toContain(
        'class="katex"',
      );
    });
    it('throws RenderLimitError when the output exceeds 2 MB', () => {
      expect(() => full('a '.repeat(1100000))).toThrow(RenderLimitError);
    });
    const nestings: Array<[string, (count: number) => string]> = [
      ['b', (count) => '<b>'.repeat(count)],
      ['self-closed b', (count) => '<b/>'.repeat(count)],
      [
        'div and stray p',
        (count) => '<div>'.repeat(count) + '</p>'.repeat(count * 1.25),
      ],
    ];
    it.each(nestings)(
      'bounds raw html nesting in linear time: %s',
      (_name, build) => {
        expectLinear(
          (count) =>
            full(build(count)) + renderMarkdown(build(count), 'problem'),
          10000,
        );
        expect(() => full(build(50000))).toThrow(RenderLimitError);
      },
    );
    it.each([
      ['mtext in math', '<math><mtext>'],
      ['desc in svg', '<svg><desc>'],
      ['foreignObject in svg', '<svg><foreignObject>'],
      ['mi in math', '<math><mi>'],
      ['annotation-xml in math', '<math><annotation-xml>'],
      ['">" inside an attribute value', '<b title="x><svg>">'],
      ['comment', '<!--<svg>-->'],
      ['processing instruction', '<?<svg>?>'],
    ])('rejects a self-closing flood hidden behind %s', (_name, prefix) => {
      const started = performance.now();
      const html = `${prefix}${'<b/>'.repeat(49990)}`;
      expect(() => full(html)).toThrow(RenderLimitError);
      expect(() => renderMarkdown(html, 'problem')).toThrow(RenderLimitError);
      expect(performance.now() - started).toBeLessThan(CATASTROPHIC_MS);
    });
    it.each(['<svg></mi>', '<svg></title>'])(
      'keeps a self-closing flood after %s flat and fast',
      (prefix) => {
        const started = performance.now();
        const html = renderMarkdown(
          `${prefix}${'<b/>'.repeat(49990)}`,
          'problem',
        );
        expect(html).toContain('<b></b><b></b>');
        expect(performance.now() - started).toBeLessThan(CATASTROPHIC_MS);
      },
    );
    it('keeps a flood after a bogus declaration fast (markdown-it leaves a real svg open, so "/>" is legitimate)', () => {
      expectLinear(
        (count) => renderMarkdown(`<!<svg>>${'<b/>'.repeat(count)}`, 'problem'),
        8000,
      );
    });
    /** About the longest post that may be saved. */
    const LONGEST_POST = 200_000;
    const attributes: [string, string][] = [
      ['source', 'srcset'],
      ['source', 'src'],
      ['a', 'href'],
      ['img', 'src'],
      ['span', 'style'],
      ['span', 'class'],
    ];
    const fillers = [',', ' ', '<!---->', '/', 'a, '];
    it.each(
      attributes.flatMap(([tag, name]) =>
        fillers.map((filler) => ({ tag, name, filler })),
      ),
    )(
      'cleans a long $tag $name of "$filler" without stalling',
      ({ tag, name, filler }) => {
        const value = filler
          .repeat(Math.ceil(LONGEST_POST / filler.length))
          .slice(0, LONGEST_POST);
        const post = `<p><${tag} ${name}="x${value}x${filler}"></${tag}></p>`;
        for (const style of ['blog', 'problem'] as const)
          expect(timeOf(() => renderMarkdown(post, style))).toBeLessThan(
            CATASTROPHIC_MS,
          );
      },
    );
    it('renders formula-only statements without hitting the tag cap', () => {
      const letters = 'x'.repeat(999);
      const html = full(`$${letters}$ `.repeat(121));
      expect(html.match(/class="katex"/g)).toHaveLength(121);
    });
    it('keeps KaTeX svg self-closing tags out of the nesting count', () => {
      const html = full('$\\sqrt{x}$ '.repeat(600));
      expect(html.match(/class="katex"/g)).toHaveLength(600);
    });
    it('rejects markup nested deeper than 500', () => {
      expect(() => full('<div>'.repeat(501))).toThrow(RenderLimitError);
      expect(full('<div>'.repeat(50) + '</div>'.repeat(50))).toContain('<div>');
    });
  });
  it('stops treating >! as a spoiler beyond 20 levels instead of overflowing the stack', () => {
    const html = full('>! '.repeat(2000) + 'x');
    expect(html.match(/<blockquote class="spoiler">/g)).toHaveLength(20);
    expect(full('>! '.repeat(20) + 'x')).toContain('x');
    expect(() =>
      full(
        '<blockquote class="spoiler">\n'.repeat(500) +
          'x\n' +
          '</blockquote>\n'.repeat(500),
      ),
    ).not.toThrow();
  });
  it('renders unclosed html spoiler openers in linear time', () => {
    expectLinear(
      (count) => full('<blockquote class="spoiler">\n\n'.repeat(count)),
      4000,
    );
  });
  it('renders closed html spoiler pairs and unclosed openers in linear time', () => {
    expectLinear(
      (count) =>
        full(
          '<blockquote class="spoiler">\nx\n</blockquote>\n\n'.repeat(count),
        ),
      4000,
    );
  });
  it('rewrites only column-0 spoiler tags, whatever the order', () => {
    const top = '<blockquote class="spoiler">\nx\n</blockquote>';
    const quoted = '> <blockquote class="spoiler">\n> y\n> </blockquote>';
    const both = full(`${top}\n\n${quoted}`);
    expect(both).toContain(
      '<blockquote class="spoiler">\n<p>x</p>\n</blockquote>',
    );
    expect(both).not.toContain('<blockquote class="spoiler">\n<p>y');
    const reversed = full(`${quoted}\n\n${top}`);
    expect(reversed).toContain(
      '<blockquote class="spoiler">\n<p>x</p>\n</blockquote>',
    );
    expect(reversed).not.toContain('<p>y');
  });
  it('does not pair a list-item opener with a closing tag outside the list', () => {
    expect(
      full(
        '- item\n  <blockquote class="spoiler">\n  inner\n\n</blockquote>\n\noutside *text*',
      ),
    ).toContain('<p>outside <em>text</em></p>');
    expect(
      full('- item\n  <blockquote class="spoiler">\n\n</blockquote>\n\nout'),
    ).not.toContain('<blockquote class="spoiler">\n<p>');
  });
  it('does not close an html spoiler on a closing tag inside a code fence', () => {
    expect(
      full(
        '<blockquote class="spoiler">\n\n```html\n</blockquote>\n```\n\n</blockquote>\n\nafter',
      ),
    ).toBe(
      '<blockquote class="spoiler">\n<pre><code class="language-html">&lt;/blockquote&gt;\n</code></pre>\n</blockquote>\n<p>after</p>\n',
    );
  });
  it('parses legacy html spoiler blocks as Markdown', () => {
    const source =
      '<blockquote class="spoiler">\n\n```cpp\n#include <bits/stdc++.h>\nvector<long long> v;\n```\n\n</blockquote>\n\nafter';
    const expected =
      '<blockquote class="spoiler">\n<pre><code class="language-cpp">#include &lt;bits/stdc++.h&gt;\nvector&lt;long long&gt; v;\n</code></pre>\n</blockquote>\n<p>after</p>\n';
    expect(full(source)).toBe(expected);
    expect(renderMarkdown(source, 'problem')).toBe(expected);
    expect(renderMarkdown(source, 'solution')).toBe(expected);
    expect(full("<blockquote  class='spoiler' >  \nhi\n</blockquote>")).toBe(
      '<blockquote class="spoiler">\n<p>hi</p>\n</blockquote>\n',
    );
  });
  it('leaves an html spoiler raw where markdown-it would not start a new block', () => {
    const pair = '<blockquote class="spoiler">\nhidden *x*\n</blockquote>';
    for (const source of [
      `<div>\n${pair}\n</div>`,
      `<details><summary>Hint</summary>\n${pair}\n</details>`,
      `para\n${pair}`,
    ]) {
      const html = full(source);
      expect(html).toContain('<blockquote class="spoiler">\nhidden *x*\n');
      expect(html).not.toMatch(/>!|&gt;!/);
    }
  });
  it('rewrites a blank-line-separated html spoiler inside an html block', () => {
    expect(
      full(
        '<div>\n\n<blockquote class="spoiler">\nhidden *x*\n</blockquote>\n\n</div>',
      ),
    ).toBe(
      '<div>\n<blockquote class="spoiler">\n<p>hidden <em>x</em></p>\n</blockquote>\n</div>',
    );
  });
  it('keeps adjacent html spoiler pairs as separate spoilers', () => {
    const pair = (text: string) =>
      `<blockquote class="spoiler">\n${text}\n</blockquote>`;
    expect(full(`${pair('a')}\n${pair('b')}`)).toBe(
      '<blockquote class="spoiler">\n<p>a</p>\n</blockquote>\n<blockquote class="spoiler">\n<p>b</p>\n</blockquote>\n',
    );
    expect(
      full(
        `<blockquote class="spoiler">\n${pair('a')}\n${pair('b')}\n</blockquote>`,
      ),
    ).toBe(
      '<blockquote class="spoiler">\n<blockquote class="spoiler">\n<p>a</p>\n</blockquote>\n<blockquote class="spoiler">\n<p>b</p>\n</blockquote>\n</blockquote>\n',
    );
  });
  it('leaves an unclosed html spoiler to the plain HTML block, not the rest of the document', () => {
    expect(full('<blockquote class="spoiler">\nopen\n\nrest *here*')).toBe(
      '<blockquote class="spoiler">\nopen\n<p>rest <em>here</em></p>\n',
    );
  });
});

describe('user style', () => {
  it('escapes raw HTML in the user style', () => {
    const html = renderMarkdown(
      '<img src=x onerror=alert(1)> and <b>bold</b>\n\n<script>alert(1)</script>',
      'user',
    );
    expect(html).not.toMatch(/<img|<b>|<script/);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('&lt;script&gt;');
  });
});
