"""Studio shell: one format rail and one search (the icon in the top bar, or Ctrl+K).

The rail is Explore / Image / Video / Canvas / Shows / Library, with Features|Models
flyouts and one Settings button (General, Connect, Agents, Skills, Cost report,
Appearance, Account). The search indexes those same entries. Home, Assets, Edit,
Find, Supercomputer, 3D, and Collab stay in that index; they are not a second rail.
"""

from __future__ import annotations

from ts_module import ROOT, run_ts

SHELL = ROOT / "apps" / "studio" / "lib" / "studio-shell.ts"
CLIENT = ROOT / "apps" / "studio" / "app" / "studio-client.tsx"


def _run(body: str) -> None:
    names = [
        "LEGACY_PAGES",
        "RAIL_GROUPS",
        "SETTINGS_SECTIONS",
        "CLIENT_PAGES",
        "settingsSection",
        "FLYOUT_FEATURES",
        "OFF_RAIL_TOOLS",
        "TOOLS",
        "filterTools",
        "parseCollapsed",
        "railItemOn",
        "railPageIds",
        "commandSearch",
        "moveCommandIndex",
        "pickCommandHit",
        "isCommandHotkey",
        "reachablePages",
        "editTools",
        "pageFromUrl",
    ]
    result = run_ts("apps/studio/lib/studio-shell.ts", names, body)
    assert result.returncode == 0, result.stderr or result.stdout


def test_format_rail_is_the_only_rail() -> None:
    _run(
        """
const groups = RAIL_GROUPS.map((group) => (group.label || "") + ":" + group.items.map((row) => row.id).join("+")).join("|");
if (groups !== ":explore|Formats:image+video|Workflows:canvas+shows+library") {
  throw new Error("rail groups: " + groups);
}
if (RAIL_GROUPS[1].items[0].flyout !== "image" || RAIL_GROUPS[1].items[1].flyout !== "video") {
  throw new Error("Image and Video open flyouts");
}
const features = FLYOUT_FEATURES.image.map((row) => row.id).join(",") + "/" + FLYOUT_FEATURES.video.map((row) => row.id).join(",");
if (features !== "image,upscale,adapts/video,speak") throw new Error("flyout features: " + features);
// One Settings button holds the old footer, theme switch and avatar menu (2026-12-21).
const sections = SETTINGS_SECTIONS.map((row) => row.id + ":" + row.title).join(",");
if (sections !== "settings:General,keys:Connect,agents:Agents,skills:Skills,cost:Cost report,phone:Phone,appearance:Appearance,account:Account") {
  throw new Error("settings sections: " + sections);
}
if (CLIENT_PAGES.join(",") !== "agents,appearance") throw new Error("client pages");
if (settingsSection("keys")?.title !== "Connect" || settingsSection("image") !== undefined) throw new Error("settingsSection");
const onRail = new Set(railPageIds());
for (const id of ["explore", "image", "upscale", "adapts", "video", "speak", "canvas", "shows", "library", "skills", "cost", "keys", "settings", "appearance"]) {
  if (!onRail.has(id)) throw new Error(id + " left the rail");
}
for (const id of ["home", "assets", "edit", "find", "agent", "space", "collab"]) {
  if (onRail.has(id)) throw new Error(id + " must not grow a second rail");
  if (!OFF_RAIL_TOOLS.some((row) => row.page === id)) throw new Error(id + " dropped from the index");
}
const indexed = new Set(TOOLS.map((row) => row.page));
for (const id of onRail) {
  if (!indexed.has(id) && !settingsSection(id)) throw new Error("the search missed rail page " + id);
}
if (!railItemOn(RAIL_GROUPS[1].items[0], "upscale")) throw new Error("Image flyout covers upscale");
if (!railItemOn(RAIL_GROUPS[1].items[1], "speak")) throw new Error("Video flyout covers speak");
if (railItemOn(RAIL_GROUPS[1].items[0], "video")) throw new Error("Image is not Video");
"""
    )


def test_tools_filter_as_you_type() -> None:
    _run(
        """
const typed = filterTools("upsc");
if (typed.length !== 1 || typed[0].id !== "upscale") throw new Error("type filter");
if (filterTools("zzzz-nope").length !== 0) throw new Error("empty miss");
// A name comes before the other words: Edit was the third row, after two tools of the category "edit".
for (const [words, id] of [["edit", "edit"], ["Find", "find"], ["3d", "space"], ["video", "video"], ["still", "upscale"]]) {
  if (filterTools(words)[0].id !== id) throw new Error(words + " finds first " + filterTools(words)[0].id);
}
if (parseCollapsed("1") !== true || parseCollapsed("0") !== false) throw new Error("collapse");
"""
    )


def test_command_box_opens_tool_or_asset() -> None:
    _run(
        """
if (!isCommandHotkey({ key: "k", ctrlKey: true })) throw new Error("ctrl+k");
if (!isCommandHotkey({ key: "K", metaKey: true })) throw new Error("cmd+k");
if (isCommandHotkey({ key: "k" })) throw new Error("plain k");
const tools = commandSearch("");
if (!tools.some((row) => row.id === "image") || tools.some((row) => row.kind !== "tool")) {
  throw new Error("empty command lists tools");
}
const hits = commandSearch("still", {
  assets: [{ id: "still-1", kind: "image", uri: "vinci://assets/still-1" }],
  projects: [{ id: "cinema-still", title: "Cinema still", blurb: "oak cube", page: "canvas" }],
});
if (!hits.some((row) => row.kind === "tool" && row.id === "upscale")) throw new Error("tool hit");
if (!hits.some((row) => row.kind === "asset" && row.id === "still-1")) throw new Error("asset hit");
if (!hits.some((row) => row.kind === "project" && row.id === "cinema-still")) throw new Error("project hit");
const onlyAsset = commandSearch("sha-cube", {
  assets: [{ id: "sha-cube", kind: "image" }],
  projects: [{ id: "cinema-still", title: "Cinema still" }],
});
const picked = pickCommandHit(onlyAsset, 0);
if (!picked || picked.kind !== "asset" || picked.page !== "assets") throw new Error("enter asset");
if (moveCommandIndex(0, 1, 3) !== 1 || moveCommandIndex(0, -1, 3) !== 2) throw new Error("arrows");
if (pickCommandHit([], 0) !== null) throw new Error("empty pick");
"""
    )


def test_no_page_lost() -> None:
    _run(
        """
const pages = new Set(reachablePages());
for (const id of LEGACY_PAGES) {
  if (!pages.has(id)) throw new Error("lost page " + id);
}
for (const id of ["home", "assets", "edit"]) {
  if (!pages.has(id)) throw new Error("missing new page " + id);
}
// The avatar menu left (2026-12-21): its pages are in the search or in Settings.
const indexed = new Set(TOOLS.map((row) => row.page));
for (const id of ["keys", "cost", "agent", "space", "collab", "find"]) {
  if (!indexed.has(id)) throw new Error("the search misses " + id);
}
for (const id of ["settings", "agents", "appearance", "account"]) {
  if (!pages.has(id) || !settingsSection(id)) throw new Error("Settings missing " + id);
}
if (editTools().map((row) => row.id).join() !== "upscale,adapts") throw new Error("edit index");
const models = commandSearch("flux", {
  models: [{ id: "flux", title: "Flux", blurb: "wavespeed", page: "image", flyout: "image" }],
});
if (!models.some((row) => row.kind === "model" && row.id === "flux" && row.page === "image")) {
  throw new Error("command indexes flyout models");
}
"""
    )


def test_studio_client_wires_shell() -> None:
    """The TS Studio uses the shell module; old pages stay as renderers."""
    body = CLIENT.read_text(encoding="utf-8")
    assert 'from "../lib/studio-shell"' in body
    assert 'data-testid="command-box"' in body
    assert 'data-testid="studio-sidebar"' in body
    assert "isCommandHotkey" in body
    assert "RAIL_GROUPS" in body
    assert "FLYOUT_FEATURES" in body
    assert 'className="rail-flyout"' in body
    assert "SIDEBAR_CORE" not in body
    # Settings lists only the sections a host serves (all of them on the local daemon, but Account).
    assert "SETTINGS_SECTIONS.filter((row) => served(row.id))" in body
    assert 'data-testid="rail-settings"' in body and 'data-testid="settings-page"' in body
    # The bar has one search. "All tools", a second list of the same pages, left it (COREPRODUC-1026).
    assert 'data-testid="search-open"' in body
    for gone in ("RAIL_FOOTER", "AVATAR_MENU", "avatarOpen", "<ThemeToggle", "all-tools"):
        assert gone not in body, gone
    assert 'page === "home"' in body
    assert 'page === "assets"' in body
    assert 'page === "edit"' in body
    for needle in (
        'page === "agent"',
        'page === "space"',
        'page === "collab"',
        'page === "keys"',
        'page === "skills"',
        'page === "find"',
        'page === "cost"',
        'page === "explore"',
        "Supercomputer",
        "Collab",
        "Talking scenes open Video",
    ):
        assert needle in body
    assert SHELL.is_file()


def test_studio_follows_a_host() -> None:
    """A host (Vinci Platform, COREPRODUC-585) lists its pages and price unit in /doctor; runs poll to the end."""
    body = CLIENT.read_text(encoding="utf-8")
    assert "setPriceUnit(host.currency)" in body
    # Nothing counts as served before /doctor answers, so no local page flashes in a host's rail.
    # Credits ("account") is a host page only (COREPRODUC-747): the local Studio never serves it.
    assert "(CLIENT_PAGES.includes(id) ||" in body
    assert '(id === "account" && !!doctor.host) ||' in body
    assert 'hostPages?.length ? hostPages.includes(id) : id !== "account"));' in body
    for needle in (
        "group.items.filter((item) => served(item.id))",
        "FLYOUT_FEATURES[kind].filter((row) => served(row.id))",
        "SETTINGS_SECTIONS.filter((row) => served(row.id))",
        "}).filter((hit) => !hit.page || served(hit.page));",
        "if (!served(next)) return;",
        'target="_top"',
    ):
        assert needle in body, needle
    # A host answers POST /runs at once; startRun polls GET /runs/{id} until the state is final.
    assert 'const RUN_GOING = new Set(["created", "queued", "running"]);' in body
    assert body.count('api<Run>("/runs", {') == 1


def test_page_generate_runs_the_page_not_the_canvas() -> None:
    """After a canvas edit, Generate on Image or Video sends a page run (COREPRODUC-585): it ran the graph."""
    body = CLIENT.read_text(encoding="utf-8")
    assert 'const graphRun = !!opts?.graph || (page === "canvas" && graphEdited);' in body
    assert "(graphEdited || !!opts?.graph)" not in body and "(graphEdited || opts?.graph)" not in body


def test_plain_error_reads_json_detail_and_network_failures() -> None:
    """COREPRODUC-642 (STU-10, STU-16): a 415 body and "Failed to fetch" reached the user raw or generic."""
    result = run_ts(
        "apps/studio/app/ui/plain-text.ts",
        ["plainError"],
        """
const eq = (a, b, m) => { if (a !== b) throw new Error(m + ": " + a); };
eq(plainError(new Error('{"detail":"Upload an image, a video or an audio file."}')), "Upload an image, a video or an audio file.", "json detail");
eq(plainError(new TypeError("Failed to fetch")), "Could not reach Vinci. Check your connection, then try again.", "network");
eq(plainError(new Error("Load failed")), "Could not reach Vinci. Check your connection, then try again.", "safari network");
eq(plainError(new Error("404 page not found\\n")), "Could not reach Vinci. Check your connection, then try again.", "tailscale, vinci closed");
eq(plainError(new Error('{"detail":[{"loc":["body"]}]}')).startsWith("Something went wrong"), true, "list detail stays generic");
eq(plainError("Studio generation is not available for free users."), "Studio generation is not available for free users.", "plain text");
""",
    )
    assert result.returncode == 0, result.stderr or result.stdout


def test_page_comes_from_the_url() -> None:
    """COREPRODUC-642 (STU-07): reload, /studio?page=video and #canvas all opened Image."""
    _run("""
const eq = (a, b, m) => { if (a !== b) throw new Error(m + ": " + a); };
eq(pageFromUrl("", "#video"), "video", "hash");
eq(pageFromUrl("?page=canvas", ""), "canvas", "query");
eq(pageFromUrl("?page=canvas", "#shows"), "shows", "hash wins");
eq(pageFromUrl("", "#nope"), "", "unknown page");
eq(pageFromUrl("", "#shows/lamp-oil-b1b8cc8b/cut/e01"), "shows", "a place in the page (COREPRODUC-698)");
eq(pageFromUrl("", "#video/motion-control"), "video", "a tab");
eq(pageFromUrl("", ""), "", "none");
eq(pageFromUrl("?page=video", "#%"), "video", "a malformed hash names no page");
eq(pageFromUrl("", "#account"), "account", "the host Credits link (COREPRODUC-747)");
""")
    client = CLIENT.read_text(encoding="utf-8")
    assert 'w.history.pushState(w.history.state, "", "#" + page)' in client
    assert 'addEventListener("popstate", onPop)' in client
    assert "sessionStorage.setItem(DRAFT_STORAGE_KEY" in client
