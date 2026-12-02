import { fellRows, startBunz } from "./bunz.js";
import { hydrateIcons, icon } from "./icons.js";

const $ = (sel) => document.querySelector(sel);
const REFRESH_MS = 2 * 60 * 1000;

const state = {
	repos: [],
	sizes: {},
	selected: new Set(),
	selectAnchor: null,
	op: null,
	statusLabel: null,
	progress: null,
	busy: new Map(),
	felled: new Set(),
	sort: "stale",
	loading: false,
	git: "idle",
	loadError: null,
	adding: false,
};

try {
	const saved = localStorage.getItem("mdc.sort");
	if (saved === "size" || saved === "oldest" || saved === "stale") state.sort = saved;
} catch {}

async function api(path, options = {}) {
	let res;
	try {
		res = await fetch(path, {
			...options,
			headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
		});
	} catch {
		throw new Error("Magic Dev Center isn't running.");
	}
	const body = await res.json().catch(() => ({ error: res.statusText }));
	if (!res.ok) throw new Error(body.error ?? res.statusText);
	return body;
}

function el(tag, attrs = {}, ...children) {
	const node = document.createElement(tag);
	for (const [k, v] of Object.entries(attrs)) {
		if (v === undefined || v === null || v === false) continue;
		if (k === "class") node.className = v;
		else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
		else node.setAttribute(k, v === true ? "" : v);
	}
	for (const child of children.flat()) {
		if (child === null || child === undefined || child === false) continue;
		node.append(child instanceof Node ? child : document.createTextNode(String(child)));
	}
	return node;
}

function badge({ text, tone = "neutral", title, href }) {
	return el(href ? "a" : "span", {
		class: `badge ${tone}`,
		title,
		href,
		target: href ? "_blank" : undefined,
		rel: href ? "noreferrer" : undefined,
	}, text);
}

function ago(iso) {
	if (!iso) return "";
	const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.round(mins / 60);
	if (hours < 48) return `${hours}h ago`;
	return `${Math.round(hours / 24)}d ago`;
}

function formatBytes(bytes) {
	if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return "";
	if (bytes < 1024) return `${bytes} B`;
	const mb = bytes / 1024 ** 2;
	if (mb < 1024) return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
	return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function shortPath(path, root) {
	if (path === root) return ".";
	if (path.startsWith(`${root}/`)) return `.${path.slice(root.length)}`;
	return path;
}

function confirmDialog({ title, body, okLabel }) {
	const dialog = $("#confirm");
	$("#confirm-title").textContent = title;
	$("#confirm-body").replaceChildren(body);
	$("#confirm-ok").textContent = okLabel;
	dialog.showModal();
	return new Promise((resolve) => {
		dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
	});
}

let flashTimer;
function flash(message, isError = false) {
	let node = $("#flash");
	if (!node) {
		node = el("pre", { id: "flash" });
		document.body.append(node);
	}
	node.textContent = message;
	node.className = isError ? "error" : "";
	node.hidden = false;
	clearTimeout(flashTimer);
	flashTimer = setTimeout(() => {
		node.hidden = true;
	}, 8000);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function compare(a, b) {
	if (a.isMain !== b.isMain) return a.isMain ? -1 : 1;
	if (state.sort === "stale" && a.stale !== b.stale) return a.stale ? -1 : 1;
	if (state.sort === "oldest") {
		const at = a.lastCommit ? Date.parse(a.lastCommit) : 0;
		const bt = b.lastCommit ? Date.parse(b.lastCommit) : 0;
		if (at !== bt) return at - bt;
	} else {
		const as = state.sizes[a.path] ?? -1;
		const bs = state.sizes[b.path] ?? -1;
		if (as !== bs) return bs - as;
	}
	return (a.branch ?? a.path).localeCompare(b.branch ?? b.path);
}

function sortWorktrees(list) {
	return [...list].sort(compare);
}

function ordered() {
	return state.repos.flatMap((repo) => sortWorktrees(repo.worktrees));
}

function selectablePaths() {
	return ordered().filter((w) => !w.isMain).map((w) => w.path);
}

function syncSelection() {
	const live = new Set(selectablePaths());
	for (const path of state.selected) if (!live.has(path)) state.selected.delete(path);
	if (state.selectAnchor && !live.has(state.selectAnchor)) state.selectAnchor = null;
}

function setSelected(path, on) {
	if (on) state.selected.add(path);
	else state.selected.delete(path);
}

function selectRange(from, to, on) {
	const paths = selectablePaths();
	const start = paths.indexOf(from);
	const end = paths.indexOf(to);
	if (start < 0 || end < 0) {
		setSelected(to, on);
		return;
	}
	const [lo, hi] = start < end ? [start, end] : [end, start];
	for (const path of paths.slice(lo, hi + 1)) setSelected(path, on);
}

function onPick(event, w, on) {
	if (w.isMain || state.op) return;
	if (event.shiftKey && state.selectAnchor) selectRange(state.selectAnchor, w.path, on);
	else {
		setSelected(w.path, on);
		state.selectAnchor = w.path;
	}
	if (event.shiftKey) window.getSelection()?.removeAllRanges();
	render();
	for (const input of document.querySelectorAll("#yard input[data-path]")) {
		if (input.dataset.path === w.path) {
			input.focus({ preventScroll: true });
			break;
		}
	}
}

function tally(worktrees) {
	let trees = 0;
	let ready = 0;
	let bytes = 0;
	let known = 0;
	let pending = 0;
	for (const w of worktrees) {
		if (w.isMain) continue;
		trees += 1;
		if (w.stale && (w.missing || w.dirty === 0)) ready += 1;
		if (w.missing) continue;
		if (typeof state.sizes[w.path] === "number") {
			bytes += state.sizes[w.path];
			known += 1;
		} else pending += 1;
	}
	return { trees, ready, bytes, known, pending };
}

function sizeLabel(stats) {
	if (!stats.trees) return "";
	if (stats.pending && !stats.known) return "measuring…";
	if (!stats.known) return "";
	return formatBytes(stats.bytes);
}

function syncChrome() {
	const locked = state.op !== null || state.loading;
	$("#refresh").disabled = locked;
	$("#repos-btn").disabled = locked;
}

function renderRow(w) {
	const selected = !w.isMain && state.selected.has(w.path);
	const busy = state.busy.get(w.path);
	const classes = ["row"];
	if (w.isMain) classes.push("is-main");
	else if (!state.op) classes.push("is-selectable");
	if (selected) classes.push("is-selected");
	if (w.stale) classes.push("is-stale");
	if (w.missing) classes.push("is-missing");
	if ((w.dirty ?? 0) > 0) classes.push("is-dirty");
	if (state.felled.has(w.path)) classes.push("is-felled");
	const name = w.branch ?? `(detached ${w.head.slice(0, 8)})`;
	const known = [
		w.isMain && badge({ text: "main", tone: "info" }),
		w.locked && badge({ text: "locked", tone: "warn", title: w.lockReason || "Locked" }),
		w.missing && badge({ text: "directory missing", tone: "bad" }),
	].filter(Boolean);
	const detail = [
		w.dirty > 0 && badge({ text: `${w.dirty} uncommitted`, tone: "warn" }),
		w.pr?.url?.startsWith("https://") && badge({
			text: `PR #${w.pr.number} ${w.pr.state.toLowerCase()}`,
			tone: w.pr.state === "OPEN" ? "good" : "bad",
			href: w.pr.url,
		}),
	].filter(Boolean);
	const where = shortPath(w.path, w.repoRoot);
	const size = formatBytes(state.sizes[w.path]);
	let gitLine;
	if (state.git === "loading") {
		gitLine = el("div", { class: "badges" }, known, el("span", { class: "git-loading" }, el("i", { class: "spinner" }), "Checking git…"));
	} else if (state.git === "error") {
		gitLine = el("div", { class: "badges" }, known, el("span", { class: "git-loading" }, "Git status unavailable"));
	} else if (known.length || detail.length) {
		gitLine = el("div", { class: "badges" }, known, detail);
	}
	let actions;
	if (busy) {
		actions = el("span", { class: `status ${busy.tone}` }, busy.tone === "working" && el("i", { class: "spinner" }), busy.label);
	} else if (!state.op && !w.isMain) {
		actions = el("button", {
			type: "button",
			class: "danger-outline",
			onclick: () => chopOne(w),
		}, icon("axe"), "Chop");
	}
	return el(
		"div",
		{
			class: classes.join(" "),
			"data-row": w.path,
			onclick: (event) => {
				if (w.isMain || state.op) return;
				if (event.target.closest("button, a, input, label")) return;
				if (!event.shiftKey && window.getSelection()?.toString()) return;
				onPick(event, w, !state.selected.has(w.path));
			},
		},
		el("label", { class: "check", title: w.isMain ? "The main checkout stays" : "Select. Shift-click selects a range." }, el("input", {
			type: "checkbox",
			"data-path": w.path,
			"aria-label": `Select ${name}`,
			checked: selected || undefined,
			disabled: w.isMain || state.op ? true : undefined,
			onclick: (event) => {
				event.stopPropagation();
				onPick(event, w, event.currentTarget.checked);
			},
		})),
		icon("tree"),
		el(
			"div",
			{ class: "row-main" },
			el("div", { class: "title" }, name),
			el(
				"div",
				{ class: "meta" },
				where !== "." && el("span", { class: "mono" }, where),
				size && el("span", {}, size),
				state.git === "ready" && w.lastCommit && el("span", {}, `last commit ${ago(w.lastCommit)}`),
			),
			gitLine,
		),
		el("div", { class: "row-actions" }, actions),
	);
}

function renderStand(repo) {
	const rows = sortWorktrees(repo.worktrees);
	const stats = tally(rows);
	const size = sizeLabel(stats);
	const linked = rows.filter((w) => !w.isMain);
	return el(
		"section",
		{ class: "stand" },
		el(
			"div",
			{ class: "stand-head" },
			el(
				"div",
				{ class: "stand-title" },
				el("h2", {}, repo.name),
				el("span", { class: "mono path muted" }, repo.root),
			),
			el(
				"div",
				{ class: "stand-actions" },
				el("span", { class: "stand-meta" }, [
					linked.length ? `${linked.length} worktree${linked.length === 1 ? "" : "s"}` : "main only",
					size,
				].filter(Boolean).join(" · ")),
				!state.op && el("button", {
					type: "button",
					class: "text-btn",
					title: "Take this repo off the list. Nothing on disk is deleted.",
					onclick: () => unwatch(repo.root),
				}, "Stop watching"),
			),
		),
		repo.prWarning && el("p", { class: "warning", title: repo.prWarning }, "Pull request status unavailable. Auto-Chop will skip merged pull requests until it loads."),
		repo.error && el("p", { class: "error banner" }, repo.error),
		!repo.error && rows.map(renderRow),
		!repo.error && linked.length === 0 && el("p", { class: "empty" }, "No linked worktrees."),
	);
}

function summaryLine() {
	const stats = tally(ordered());
	if (!stats.trees) return "Main checkouts only. Linked worktrees will show up here.";
	const size = sizeLabel(stats);
	const noun = stats.trees === 1 ? "worktree" : "worktrees";
	const ready = state.git === "loading" ? "checking git…" : state.git === "error" ? "git status unavailable" : `${stats.ready} ready to chop`;
	return [`${stats.trees} ${noun}`, ready, size].filter((part) => part !== "").join(" · ");
}

function toolbar() {
	const removable = selectablePaths();
	const selectedCount = removable.filter((path) => state.selected.has(path)).length;
	const all = el("input", {
		id: "worktree-select-all",
		type: "checkbox",
		disabled: state.op || removable.length === 0 ? true : undefined,
		onclick: (event) => {
			if (state.op) {
				event.preventDefault();
				return;
			}
			const on = event.currentTarget.checked;
			for (const path of selectablePaths()) setSelected(path, on);
			state.selectAnchor = null;
			render();
		},
	});
	all.checked = removable.length > 0 && selectedCount === removable.length;
	all.indeterminate = selectedCount > 0 && selectedCount < removable.length;
	const sort = el(
		"select",
		{
			"aria-label": "Sort worktrees",
			onchange: (event) => {
				state.sort = event.target.value;
				try { localStorage.setItem("mdc.sort", state.sort); } catch {}
				render();
			},
		},
		el("option", { value: "stale" }, "Ready to chop"),
		el("option", { value: "size" }, "Largest"),
		el("option", { value: "oldest" }, "Oldest"),
	);
	sort.value = state.sort;
	const chopping = state.op === "batch" && state.statusLabel;
	const felling = state.op === "prune" && state.statusLabel;
	return el(
		"div",
		{ class: "toolbar-wrap" },
		el("p", { class: "summary" }, summaryLine()),
		el(
			"div",
			{ class: "toolbar" },
			el(
				"div",
				{ class: "select-bar" },
				el("label", { class: "check" }, all, "Select all"),
				el("span", { class: "muted" }, selectedCount ? `${selectedCount} selected` : ""),
				el("button", {
					type: "button",
					class: "danger-outline",
					disabled: state.op !== null || selectedCount === 0,
					onclick: chopSelected,
				}, chopping ? el("i", { class: "spinner" }) : icon("axe"), chopping ? state.statusLabel : selectedCount ? `Chop ${selectedCount}` : "Chop selected"),
			),
			el(
				"div",
				{ class: "toolbar-actions" },
				el("label", { class: "sort" }, "Sort", sort),
				el("button", {
					id: "prune",
					type: "button",
					class: "danger-outline",
					disabled: state.op !== null || state.git === "loading",
					title: state.git === "loading" ? "Checking git status…" : "Chop clean worktrees whose pull request merged or closed, and worktrees whose directory is gone. Dirty and locked stay.",
					onclick: runPrune,
				}, felling ? el("i", { class: "spinner" }) : icon("axe"), felling ? state.statusLabel : "Auto-Chop"),
			),
		),
		el("progress", { max: "1", value: String(state.progress ?? 0), hidden: state.progress === null }),
	);
}

function offlinePanel() {
	return el(
		"div",
		{ class: "setup" },
		el("h2", {}, "Bunz can't hear the server"),
		el("p", {}, state.loadError),
		el("button", { class: "primary", type: "button", onclick: () => refreshAll() }, "Try again"),
	);
}

function render() {
	syncSelection();
	const parts = [];
	if (!state.repos.length && state.loadError) parts.push(offlinePanel());
	else {
		if (state.loadError) parts.push(el("p", { class: "error banner" }, state.loadError));
		parts.push(state.repos.length ? el("div", { class: "work" }, toolbar(), state.repos.map(renderStand)) : setupForm());
	}
	$("#yard").replaceChildren(...parts.flat());
	syncChrome();
}

function setupForm() {
	const error = el("p", { class: "error", hidden: true });
	const input = el("input", {
		type: "text",
		spellcheck: "false",
		autocomplete: "off",
		autocapitalize: "off",
		placeholder: "/Users/you/src/repo",
	});
	return el(
		"form",
		{
			class: "setup",
			onsubmit: async (event) => {
				event.preventDefault();
				await addPath(input.value, error);
			},
		},
		el("h2", {}, "Point Bunz at a repo"),
		el("p", {}, "Git lists every worktree of that repo, wherever it sits on disk. You can add another repo later."),
		el("label", { class: "field" }, "Repo path", input),
		error,
		el("button", { class: "primary", type: "submit", disabled: state.adding }, "Start chopping"),
	);
}

function worktreeList(items) {
	return el("ul", { class: "confirm-list" }, items.map((w) => el(
		"li",
		{},
		el("code", {}, w.branch ?? shortPath(w.path, w.repoRoot)),
		` — ${w.repoName} · ${shortPath(w.path, w.repoRoot)}`,
		w.reason ? ` (${w.reason})` : "",
	)));
}

function lock(op) {
	state.op = op;
	render();
}

function unlock() {
	state.op = null;
	state.statusLabel = null;
	state.progress = null;
	render();
}

function setBusy(path, label, tone) {
	state.busy.set(path, { label, tone });
	render();
}

async function removeWithStatus({ w, requireClean, forceLocked }) {
	setBusy(w.path, "Chopping…", "working");
	try {
		const { steps } = await api("/api/worktrees/remove", {
			method: "POST",
			body: JSON.stringify({ path: w.path, requireClean, forceLocked }),
		});
		setBusy(w.path, "Chopped", "done");
		return { ok: true, detail: steps.join("\n") };
	} catch (err) {
		setBusy(w.path, err.message, "failed");
		return { ok: false, detail: err.message };
	}
}

async function finishBusy() {
	fellRows([...document.querySelectorAll(".row.is-felled")]);
	await delay(900);
	state.felled.clear();
	state.busy.clear();
	await loadWorktrees();
}

async function chopOne(w) {
	if (state.op || w.isMain) return;
	const body = el(
		"div",
		{},
		el("p", {}, "Runs git worktree remove --force, then git branch -D. The remote branch is left alone."),
		worktreeList([w]),
		w.locked && el("p", { class: "error" }, w.lockReason ? `Locked: ${w.lockReason}. Chopping removes it anyway.` : "This worktree is locked. Chopping removes it anyway."),
		w.dirty > 0 && el("p", { class: "error" }, `${w.dirty} uncommitted changes will be lost.`),
	);
	if (!(await confirmDialog({ title: "Chop this worktree?", body, okLabel: "Chop" }))) return;
	lock("remove");
	try {
		const result = await removeWithStatus({ w, requireClean: false, forceLocked: w.locked });
		if (result.ok) {
			state.selected.delete(w.path);
			state.felled.add(w.path);
		}
		flash(result.detail, !result.ok);
		render();
		await finishBusy();
	} finally {
		unlock();
	}
}

async function chopSelected() {
	if (state.op) return;
	const chosen = ordered().filter((w) => !w.isMain && state.selected.has(w.path));
	if (!chosen.length) return;
	const dirty = chosen.filter((w) => w.dirty > 0);
	const locked = chosen.filter((w) => w.locked);
	const noun = chosen.length === 1 ? "worktree" : "worktrees";
	const body = el(
		"div",
		{},
		el("p", {}, "Runs git worktree remove --force, then git branch -D, for each one. Remote branches are left alone."),
		worktreeList(chosen),
		locked.length > 0 && el("p", { class: "error" }, `${locked.length} locked worktree${locked.length === 1 ? "" : "s"} will be removed anyway.`),
		dirty.length > 0 && el("p", { class: "error" }, dirty.length === 1
			? `${dirty[0].dirty} uncommitted changes will be lost.`
			: `Uncommitted changes in ${dirty.length} worktrees will be lost.`),
	);
	if (!(await confirmDialog({ title: `Chop ${chosen.length} ${noun}?`, body, okLabel: "Chop" }))) return;
	lock("batch");
	const report = [];
	try {
		for (const [i, w] of chosen.entries()) {
			state.statusLabel = `Chopping ${i + 1} of ${chosen.length}…`;
			state.progress = i / chosen.length;
			const result = await removeWithStatus({ w, requireClean: false, forceLocked: w.locked });
			report.push(`${result.ok ? "OK" : "FAILED"} ${w.branch ?? w.path}: ${result.detail.replace(/\n/g, "; ")}`);
			if (result.ok) {
				state.selected.delete(w.path);
				state.felled.add(w.path);
			}
		}
		state.progress = 1;
		flash(report.join("\n"), report.some((line) => !line.startsWith("OK")));
		render();
		await finishBusy();
	} finally {
		unlock();
	}
}

async function runPrune() {
	if (state.op) return;
	lock("prune");
	state.statusLabel = "Checking…";
	render();
	try {
		let preview;
		try {
			preview = await api("/api/worktrees/prune-preview");
		} catch (err) {
			flash(err.message, true);
			return;
		}
		state.statusLabel = null;
		state.progress = null;
		render();
		if (!preview.remove.length) {
			const notes = [];
			if (preview.skippedDirty.length) notes.push(`${preview.skippedDirty.length} dirty`);
			if (preview.skippedLocked.length) notes.push(`${preview.skippedLocked.length} locked`);
			const extra = notes.length ? ` Left alone: ${notes.join(", ")}.` : "";
			const warning = preview.prWarnings?.length ? ` ${preview.prWarnings.join(" ")}` : "";
			flash(`Nothing to auto-chop.${extra}${warning}`);
			return;
		}
		const body = el(
			"div",
			{},
			el("p", {}, "Removes these worktrees and their local branches. A merged or closed PR, or a missing directory, is what put them here."),
			worktreeList(preview.remove),
			preview.skippedDirty.length > 0 && el("p", { class: "muted" }, "Left alone, uncommitted changes:"),
			preview.skippedDirty.length > 0 && worktreeList(preview.skippedDirty),
			preview.skippedLocked.length > 0 && el("p", { class: "muted" }, "Left alone, locked:"),
			preview.skippedLocked.length > 0 && worktreeList(preview.skippedLocked),
		);
		if (!(await confirmDialog({ title: `Auto-chop ${preview.remove.length} worktree${preview.remove.length === 1 ? "" : "s"}?`, body, okLabel: "Auto-Chop" }))) return;
		const report = [];
		for (const [i, w] of preview.remove.entries()) {
			state.statusLabel = `Chopping ${i + 1} of ${preview.remove.length}…`;
			state.progress = i / preview.remove.length;
			const result = await removeWithStatus({ w, requireClean: true, forceLocked: false });
			report.push(`${result.ok ? "OK" : "FAILED"} ${w.branch ?? w.path}: ${result.detail.replace(/\n/g, "; ")}`);
			if (result.ok) {
				state.selected.delete(w.path);
				state.felled.add(w.path);
			}
		}
		for (const w of preview.skippedDirty) report.push(`SKIPPED ${w.branch ?? w.path}: ${w.dirty ?? "unknown"} uncommitted changes`);
		for (const w of preview.skippedLocked) report.push(`SKIPPED ${w.branch ?? w.path}: locked`);
		state.progress = 1;
		flash(report.join("\n"), report.some((line) => line.startsWith("FAILED")));
		render();
		await finishBusy();
	} finally {
		unlock();
	}
}

async function loadWorktrees({ forceSizes = false } = {}) {
	try {
		const brief = await api("/api/worktrees?brief=1");
		state.repos = brief.repos;
		state.loadError = null;
		state.git = brief.repos.some((repo) => repo.worktrees.length) ? "loading" : "ready";
		state.loading = false;
		render();
	} catch (err) {
		state.loadError = err.message;
		state.git = "error";
		render();
		return;
	}
	try {
		const full = await api("/api/worktrees");
		const stillEmpty = state.repos.length === 0 && full.repos.length === 0;
		state.repos = full.repos;
		state.git = "ready";
		if (!stillEmpty) render();
	} catch {
		state.git = "error";
		if (state.repos.length) render();
	}
	api(`/api/worktrees/sizes${forceSizes ? "?force=1" : ""}`)
		.then((sizes) => {
			state.sizes = sizes;
			if (state.op || state.repos.length === 0) return;
			render();
		})
		.catch(() => {});
}

async function refreshAll({ forceSizes = false } = {}) {
	if (state.op) return;
	state.loading = true;
	syncChrome();
	await loadWorktrees({ forceSizes });
	$("#updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
	state.loading = false;
	syncChrome();
}

async function addPath(path, errorNode) {
	if (state.adding) return;
	state.adding = true;
	errorNode.hidden = true;
	try {
		const { repo } = await api("/api/repos", { method: "POST", body: JSON.stringify({ path }) });
		if (repo.note) flash(repo.note);
		await loadWorktrees({ forceSizes: true });
		const dialog = $("#repo-dialog");
		if (dialog.open) {
			$("#repo-path").value = "";
			renderRepoDialog();
		}
	} catch (err) {
		errorNode.hidden = false;
		errorNode.textContent = err.message;
	} finally {
		state.adding = false;
	}
}

function renderRepoDialog() {
	const list = $("#repo-list");
	if (!state.repos.length) {
		list.replaceChildren(el("p", { class: "muted" }, "No repos yet."));
		return;
	}
	list.replaceChildren(...state.repos.map((repo) => el(
		"div",
		{ class: "repo-row" },
		el("span", { class: "mono" }, repo.root),
		el("button", {
			type: "button",
			class: "text-btn",
			title: "Take this repo off the list. Nothing on disk is deleted.",
			onclick: () => unwatch(repo.root),
		}, "Stop watching"),
	)));
}

async function unwatch(root) {
	if (state.op) return;
	try {
		await api("/api/repos", { method: "DELETE", body: JSON.stringify({ root }) });
		state.selected.clear();
		await loadWorktrees();
		if ($("#repo-dialog").open) renderRepoDialog();
	} catch (err) {
		flash(err.message, true);
	}
}

function openRepos() {
	renderRepoDialog();
	$("#repo-error").hidden = true;
	$("#repo-dialog").showModal();
}

async function init() {
	hydrateIcons();
	$("#refresh").addEventListener("click", () => refreshAll({ forceSizes: true }));
	$("#repos-btn").addEventListener("click", openRepos);
	$("#repo-close").addEventListener("click", () => $("#repo-dialog").close());
	$("#repo-form").addEventListener("submit", (event) => {
		event.preventDefault();
		addPath($("#repo-path").value, $("#repo-error"));
	});
	startBunz();
	await refreshAll();
	setInterval(() => {
		if (!state.op) refreshAll();
	}, REFRESH_MS);
}

init();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
