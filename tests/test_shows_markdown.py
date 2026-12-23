"""An agent's Markdown in a review thread (apps/studio/lib/shows-markdown.ts, COREPRODUC-901)."""

from __future__ import annotations

from ts_module import run_ts

HELPERS = r"""
const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(what + ": " + JSON.stringify(a) + " != " + JSON.stringify(b));
};
// The tree in one line: <strong>x</strong>, {1} for a citation, <pre ts>code</pre>.
const show = (node) => typeof node === "string" ? node : "cite" in node ? `{${node.cite}}`
  : node.tag === "pre" ? `<pre ${node.lang}>${node.code}</pre>`
  : `<${node.tag}${node.start === undefined ? "" : " " + node.start}>${node.kids.map(show).join("")}</${node.tag}>`;
const md = (...parts) => parseMessage(parts).map(show).join("");
const is = (text, want) => eq(md(text), want, text);
const same = (text) => is(text, `<p>${text}</p>`);
"""


def _run(body: str) -> None:
    proc = run_ts("apps/studio/lib/shows-markdown.ts", ["parseMessage", "titleOf", "citesShown"], HELPERS + body)
    assert proc.returncode == 0, proc.stderr or proc.stdout


def test_marks_lists_and_code() -> None:
    _run(
        r"""
is("The **lamp** is *too* _cold_ in `v1`.", "<p>The <strong>lamp</strong> is <em>too</em> <em>cold</em> in <code>v1</code>.</p>");
is("***Both*** and **bold *it* on** and *a **b** c*", "<p><strong><em>Both</em></strong> and <strong>bold <em>it</em> on</strong> and <em>a <strong>b</strong> c</em></p>");
is("**bold *it***", "<p><strong>bold <em>it</em></strong></p>");
is("**Use `a**b` now**", "<p><strong>Use <code>a**b</code> now</strong></p>");
is("`` a `tick` ``", "<p><code>a `tick`</code></p>");
is("Two\nlines\n\nNext", "<p>Two\nlines</p><p>Next</p>");
is("## What I saw\nWarm", "<p><strong>What I saw</strong></p><p>Warm</p>");
is("Fix:\n- one\n- **two**\n\nEnd", "<p>Fix:</p><ul><li><p>one</p></li><li><p><strong>two</strong></p></li></ul><p>End</p>");
is("3. a\n   - b\n   - c\n\n4. d\n- e", "<ol 3><li><p>a</p><ul><li><p>b</p></li><li><p>c</p></li></ul></li><li><p>d</p></li></ol><ul><li><p>e</p></li></ul>");
is("```ts\nconst a = 1;\n\n  b **c**\n```\nEnd", "<pre ts>const a = 1;\n\n  b **c**</pre><p>End</p>");
is("1. Run:\n   ```\n   a\n     b\n   ```\n2. End", "<ol 1><li><p>Run:</p><pre >a\n  b</pre></li><li><p>End</p></li></ol>");
is("````\n```\n````", "<pre >```</pre>");
"""
    )


def test_text_that_is_no_markdown_stays() -> None:
    """No character of a message gets lost, and HTML, images and links are text."""
    _run(
        r"""
for (const text of [
  "2 * 3 * 4", "2*3*4", "2 ** 3 ** 4", "snake_case_name", "__init__.py", "src/**/a.ts, lib/**/b.ts", "takes/_old_/v1",
  "**not closed", "*not closed", "a `tick", "** a **", "f(*a, *b)", "**", "```", "-", "#1 shot", "-5 stops", "*.py, *.ts",
  "https://x.test/_a_/b_c", "[a](https://x.test/a_b_c)", "![a](https://x.test/a.png)", "<b onclick=\"x()\">no</b>", "+ 2 s",
]) same(text);
is("Text\n```ts\nconst a = 1;", "<p>Text</p><pre ts>const a = 1;</pre>"); // cut off: the rest is the code, its language stays
const deep = parseMessage(["- ".repeat(1999) + "x"]);
eq(JSON.stringify(deep).length < 5000, true, "a hostile message makes no deep tree");
const from = Date.now();
for (const text of ["**a ".repeat(1000), "*a ".repeat(1300), "_a ".repeat(1300), "`".repeat(4000), "`a``".repeat(1000), "- a\n\n".repeat(800), "*a **b".repeat(600)]) parseMessage([text]);
eq(Date.now() - from < 2000, true, "no text takes long to read");
"""
    )


def test_citations_are_chips_in_the_words_and_text_in_code() -> None:
    _run(
        r"""
eq(md("Warmer ", { cite: 1 }, "."), "<p>Warmer {1}.</p>", "in the text");
eq(md("**See ", { cite: 1 }, "**\n- ", { cite: 12 }, " too"), "<p><strong>See {1}</strong></p><ul><li><p>{12} too</p></li></ul>", "in bold and in a list");
eq(md("*", { cite: 2 }, "* https://x.test", { cite: 3 }), "<p><em>{2}</em> https://x.test{3}</p>", "alone, and after an address");
eq(md("`a", { cite: 1 }, "`\n```\nb", { cite: 2 }, "\n```"), "<p><code>a[1]</code></p><pre >b[2]</pre>", "text in code");
eq(citesShown(parseMessage(["**", { cite: 1 }, "** `", { cite: 2 }, "`\n- ", { cite: 3 }])), [1, 3], "a citation in code gets its chip below the words");
eq(md("Not a chip [1]"), "<p>Not a chip [1]</p>", "a number that is no citation");
"""
    )


def test_a_title_shows_no_marks() -> None:
    """The engine cuts a title at 60 characters, also inside a mark; the director's own title stays."""
    _run(
        r"""
const thread = (title, role, text) => ({ title, messages: [{ id: "m-1", by: { role, name: "" }, text }] });
const long = "**Check that the lamp in the window is as warm as in the last shot** [1]\n- then `v2`";
eq(titleOf(thread("**Check that the lamp in the window is as warm as in the la…", "agent", long)), "Check that the lamp in the window is as warm as in the last…", "cut in a mark");
eq(titleOf(thread("**Lamp** [1] - warm", "agent", "**Lamp** [1]\n- warm")), "Lamp warm", "a short one");
eq(titleOf(thread("**Lamp**", "director", "**Lamp**")), "**Lamp**", "the director's words stay as typed");
eq(titleOf(thread("My *own* name", "agent", long)), "My *own* name", "a new name by the director");
eq(titleOf(thread("**Check", "agent", long)), "**Check", "also when it starts as the words do");
eq(titleOf(thread("[1]", "director", "[1]")), "Note", "only a number");
const fixed = thread("**B**", "agent", "**A**");
fixed.messages[0].replaced_by = "m-2";
fixed.messages.push({ id: "m-2", by: { role: "agent", name: "" }, text: "**B**" });
eq(titleOf(fixed), "B", "a corrected message");
"""
    )
