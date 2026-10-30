import { celebrate, setBunzEnabled, startBunz } from "./bunz.js";
import { hydrateIcons, icon } from "./icons.js";

const $ = (sel) => document.querySelector(sel);
const REFRESH_MS = 2 * 60 * 1000;

const state = {
	repoRoot: "",
	viewer: "",
	busy: new Map(),
	prs: null,
	worktrees: [],
	sizes: {},
	linear: null,
};

// localStorage

function readIds(key) {
	try {
		const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
		return Array.isArray(parsed) ? parsed.filter(Number.isInteger) : [];
	} catch {
		return [];
	}
}

function writeIds(key, ids) {
	try {
		localStorage.setItem(key, JSON.stringify([...new Set(ids)]));
	} catch {}
}

// GitHub sets each PR's starting review state. These overrides are what I set here, and win.
// { [prNumber]: { state: 'reviewed' | 'requested', at: ISO time } }
function readReviewStates() {
	try {
		const raw = localStorage.getItem("mdc.reviewState");
		if (raw !== null) return JSON.parse(raw) ?? {};
		// One-time carry over of marks from the earlier "mdc.markedReviewed" format.
		const old =
			JSON.parse(localStorage.getItem("mdc.markedReviewed") ?? "{}") ?? {};
		return Object.fromEntries(
			Object.entries(old).map(([n, at]) => [n, { state: "reviewed", at }]),
		);
	} catch {
		return {};
	}
}

function writeReviewStates(states) {
	try {
		localStorage.setItem("mdc.reviewState", JSON.stringify(states));
		localStorage.removeItem("mdc.markedReviewed");
	} catch {}
}

const store = {
	reviewStates: readReviewStates,
	setReviewState: (n, reviewState) =>
		writeReviewStates({
			...readReviewStates(),
			[n]: { state: reviewState, at: new Date().toISOString() },
		}),
	pinned: () => readIds("mdc.pinnedPrs"),
	hidden: () => readIds("mdc.hiddenPrs"),
	pin: (n) => writeIds("mdc.pinnedPrs", [...store.pinned(), n]),
	unpin: (n) =>
		writeIds(
			"mdc.pinnedPrs",
			store.pinned().filter((x) => x !== n),
		),
	hide: (n) => writeIds("mdc.hiddenPrs", [...store.hidden(), n]),
	unhide: (n) =>
		writeIds(
			"mdc.hiddenPrs",
			store.hidden().filter((x) => x !== n),
		),
};

// helpers

async function api(path, options = {}) {
	const res = await fetch(path, {
		...options,
		headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
	});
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
		node.append(
			child instanceof Node ? child : document.createTextNode(String(child)),
		);
	}
	return node;
}

function badge({ text, tone = "neutral", title, iconName }) {
	return el(
		"span",
		{ class: `badge ${tone}`, title },
		iconName && icon(iconName),
		text,
	);
}

function claudeLink({ folder, prompt }) {
	const params = new URLSearchParams();
	if (prompt) params.set("q", prompt);
	params.append("folder", folder || state.repoRoot);
	return `claude://code/new?${params.toString()}`;
}

function labeledIcon(iconName, label) {
	return [iconName && icon(iconName), el("span", { class: "btn-label" }, label)];
}

function claudeButton({ label, folder, prompt, iconName = "sparkles" }) {
	const href = claudeLink({ folder, prompt });
	return el(
		"a",
		{ class: "btn icon-btn claude", href },
		labeledIcon(iconName, label),
	);
}

function button({ label, iconName, className = "", onclick }) {
	return el(
		"button",
		{ type: "button", class: `btn icon-btn ${className}`, onclick },
		labeledIcon(iconName, label),
	);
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
	if (bytes === null || bytes === undefined) return "";
	const gb = bytes / 1024 ** 3;
	return gb >= 1
		? `${gb.toFixed(1)} GB`
		: `${Math.round(bytes / 1024 ** 2)} MB`;
}

function worktreeForBranch(branch) {
	return state.worktrees.find(
		(w) => !w.isMain && !w.missing && w.branch === branch,
	);
}

function worktreeForTicket(identifier) {
	const id = identifier.toLowerCase();
	return state.worktrees.find(
		(w) =>
			!w.isMain &&
			!w.missing &&
			(w.branch?.toLowerCase() === id ||
				w.path.toLowerCase().endsWith(`/${id}`)),
	);
}

function confirmDialog({ title, body, okLabel }) {
	const dialog = $("#confirm");
	$("#confirm-title").textContent = title;
	$("#confirm-body").replaceChildren(body);
	$("#confirm-ok").textContent = okLabel;
	dialog.showModal();
	return new Promise((resolve) => {
		dialog.addEventListener(
			"close",
			() => resolve(dialog.returnValue === "ok"),
			{ once: true },
		);
	});
}

function errorBox(message) {
	return el("p", { class: "error" }, message);
}

// services

async function loadServices() {
	try {
		const services = await api("/api/services");
		$("#services").replaceChildren(
			...services.map((s) =>
				el(
					"span",
					{ class: `svc ${s.up ? "up" : "down"}`, title: `:${s.port}` },
					el("i"),
					`${s.name} :${s.port}`,
				),
			),
		);
	} catch (err) {
		$("#services").replaceChildren(errorBox(err.message));
	}
}

// PRs

const CI_BADGE = {
	SUCCESS: { text: "CI passed", tone: "ci-pass", iconName: "check" },
	FAILURE: { text: "CI failed", tone: "bad", iconName: "x" },
	ERROR: { text: "CI error", tone: "bad", iconName: "x" },
	PENDING: { text: "CI running", tone: "warn", iconName: "clock" },
	EXPECTED: { text: "CI waiting", tone: "warn", iconName: "clock" },
};
const DECISION_BADGE = {
	APPROVED: { text: "Approved", tone: "approved", iconName: "checkCircle" },
	CHANGES_REQUESTED: {
		text: "Changes requested",
		tone: "bad",
		iconName: "xCircle",
	},
	REVIEW_REQUIRED: { text: "Needs review", tone: "neutral", iconName: "eye" },
};
const MY_REVIEW_BADGE = {
	APPROVED: { label: "You approved", iconName: "checkCircle" },
	CHANGES_REQUESTED: { label: "You requested changes", iconName: "xCircle" },
	COMMENTED: { label: "You commented", iconName: "message" },
	DISMISSED: { label: "Your review was dismissed", iconName: "undo" },
};

function myReviewBadge({ review }) {
	if (!review) return null;
	const { label, iconName } = MY_REVIEW_BADGE[review.state] ?? {
		label: `You reviewed (${review.state.toLowerCase()})`,
		iconName: "eye",
	};
	const title = new Date(review.submittedAt).toLocaleString();
	return badge({
		text: `${label} · ${ago(review.submittedAt)}`,
		tone: "mine",
		title,
		iconName,
	});
}

// My override wins, unless I submitted a GitHub review after setting it.
function effectiveReviewState({ pr, origin, overrides }) {
	const override = overrides[pr.number];
	const reviewedAfter =
		override &&
		pr.myReview &&
		new Date(pr.myReview.submittedAt) > new Date(override.at);
	return override && !reviewedAfter ? override.state : origin;
}

// The newest of my GitHub review and my "reviewed" override, so "updated since" compares against both.
function lastReviewedAt({ pr, override }) {
	const markedAt = override?.state === "reviewed" ? override.at : null;
	const times = [pr.myReview?.submittedAt, markedAt]
		.filter(Boolean)
		.map((t) => new Date(t).getTime());
	return times.length ? Math.max(...times) : null;
}

// Submitting a review bumps updatedAt itself, so ignore activity within a minute of it.
const ACTIVITY_GRACE_MS = 60 * 1000;

function prRow({ pr, section, reviewState }) {
	const hidden = store.hidden().includes(pr.number);
	const worktree = worktreeForBranch(pr.branch);
	const folder = worktree?.path;
	const ciFailing = pr.ci === "FAILURE" || pr.ci === "ERROR";
	const isMine = pr.author === state.viewer;
	const reviewed = reviewState === "reviewed";
	const reviewedAt = reviewed
		? lastReviewedAt({ pr, override: store.reviewStates()[pr.number] })
		: null;
	const updatedSince =
		reviewedAt !== null &&
		new Date(pr.updatedAt).getTime() - reviewedAt > ACTIVITY_GRACE_MS;

	// CI and review decision sit in fixed-width slots so they line up row to row.
	const ciBadge =
		pr.ci && badge(CI_BADGE[pr.ci] ?? { text: `CI ${pr.ci.toLowerCase()}` });
	const decisionBadge =
		DECISION_BADGE[pr.reviewDecision] &&
		badge(DECISION_BADGE[pr.reviewDecision]);
	const flags = [
		myReviewBadge({ review: pr.myReview }),
		updatedSince &&
			badge({
				text: "Updated since your review",
				tone: "warn",
				iconName: "activity",
			}),
		pr.isDraft && badge({ text: "Draft", iconName: "pencil" }),
		pr.mergeable === "CONFLICTING" &&
			badge({ text: "Conflicts", tone: "bad", iconName: "alert" }),
		pr.state &&
			pr.state !== "OPEN" &&
			badge({ text: pr.state.toLowerCase(), iconName: "merge" }),
		worktree &&
			badge({
				text: "worktree",
				tone: "info",
				title: worktree.path,
				iconName: "folder",
			}),
	];

	const actions = [];
	if (!isMine) {
		const reviewLabel = pr.myReview || reviewed ? "Re-review" : "Review";
		actions.push(
			claudeButton({
				label: reviewLabel,
				folder,
				prompt: ` review-like bjimz #${pr.number}`,
			}),
		);
	} else {
		actions.push(
			claudeButton({
				label: "Address review",
				folder,
				prompt: `Address the review feedback on PR #${pr.number} (${pr.url}).`,
			}),
		);
		if (ciFailing) {
			actions.push(
				claudeButton({
					label: "Fix CI",
					folder,
					prompt: `CI is failing on PR #${pr.number} (${pr.url}). Diagnose and fix it.`,
					iconName: "wrench",
				}),
			);
		}
	}
	if (pr.previewUrl) {
		actions.push(
			el(
				"a",
				{
					class: "btn icon-btn",
					href: pr.previewUrl,
					target: "_blank",
					rel: "noreferrer",
				},
				labeledIcon("eye", "Preview"),
			),
		);
	}

	if (!isMine) {
		const onMark = (e) => {
			store.setReviewState(pr.number, reviewed ? "requested" : "reviewed");
			if (!reviewed) celebrate({ x: e.clientX, y: e.clientY });
			renderPrs();
		};
		actions.push(
			reviewed
				? button({
						label: "Unmark reviewed",
						iconName: "undo",
						className: "mark",
						onclick: onMark,
					})
				: button({
						label: "Mark reviewed",
						iconName: "bookmarkCheck",
						className: "mark",
						onclick: onMark,
					}),
		);
	}

	const removeLabel =
		section === "pinned" ? "Unpin" : hidden ? "Unhide" : "Hide";
	const onRemove = () => {
		if (section === "pinned") store.unpin(pr.number);
		else if (hidden) store.unhide(pr.number);
		else store.hide(pr.number);
		section === "pinned" ? loadPrs() : renderPrs();
	};
	const removeIcon = section === "pinned" ? "pin" : hidden ? "eye" : "eyeOff";
	actions.push(
		button({
			label: removeLabel,
			iconName: removeIcon,
			className: "ghost",
			onclick: onRemove,
		}),
	);

	return el(
		"div",
		{ class: `row ${hidden ? "is-hidden" : ""}` },
		el(
			"div",
			{ class: "row-main" },
			el(
				"div",
				{ class: "title-line" },
				el(
					"a",
					{
						href: pr.url,
						target: "_blank",
						rel: "noreferrer",
						class: "title",
						title: pr.title,
					},
					`#${pr.number} ${pr.title}`,
				),
				el(
					"span",
					{ class: "who muted" },
					icon("user"),
					`${pr.author} · ${ago(pr.updatedAt)}`,
				),
			),
			el(
				"div",
				{ class: "pr-status" },
				el("span", { class: "slot" }, ciBadge),
				el("span", { class: "slot" }, decisionBadge),
				el("span", { class: "slot flags" }, flags),
			),
		),
		el("div", { class: "row-actions" }, actions),
	);
}

function renderPrs() {
	const target = $("#prs");
	if (!state.prs) return;
	if (state.prs.error) {
		target.replaceChildren(errorBox(state.prs.error));
		return;
	}
	const showHidden = $("#show-hidden").getAttribute("aria-pressed") === "true";
	const hidden = store.hidden();
	const overrides = store.reviewStates();

	// Each PR I didn't write gets one review state: GitHub's list sets the start, my override wins.
	const reviewStateOf = new Map();
	for (const [prs, origin] of [
		[state.prs.review, "requested"],
		[state.prs.reviewed, "reviewed"],
		[state.prs.pinned, null],
	]) {
		for (const pr of prs) {
			if (pr.author === state.viewer || reviewStateOf.has(pr.number)) continue;
			reviewStateOf.set(
				pr.number,
				effectiveReviewState({ pr, origin, overrides }),
			);
		}
	}
	const all = [...state.prs.review, ...state.prs.reviewed, ...state.prs.pinned];
	const inState = (wanted) =>
		all.filter((pr) => reviewStateOf.get(pr.number) === wanted);

	const seen = new Set();
	const sections = [
		["Mine", "mine", state.prs.mine, "user"],
		["Review requested", "review", inState("requested"), "eye"],
		["Reviewed by me", "reviewed", inState("reviewed"), "checkCircle"],
		["Pinned", "pinned", state.prs.pinned, "pin"],
	].map(([label, key, prs, iconName]) => {
		const rows = prs
			.filter((pr) => !seen.has(pr.number) && (seen.add(pr.number), true))
			.filter(
				(pr) => key === "pinned" || showHidden || !hidden.includes(pr.number),
			)
			.map((pr) =>
				prRow({
					pr,
					section: key,
					reviewState: reviewStateOf.get(pr.number) ?? null,
				}),
			);
		return el(
			"div",
			{ class: "group" },
			el(
				"h3",
				{},
				icon(iconName),
				label,
				el("span", { class: "count" }, rows.length),
			),
			rows.length ? rows : el("p", { class: "muted empty" }, "None"),
		);
	});
	target.replaceChildren(...sections);
}

async function loadPrs() {
	try {
		state.prs = await api(`/api/prs?pinned=${store.pinned().join(",")}`);
	} catch (err) {
		state.prs = { error: err.message };
	}
	renderPrs();
}

let searchTimer;
let searchSeq = 0;
function setupSearch() {
	const input = $("#pr-search");
	const results = $("#pr-search-results");
	const close = () => {
		results.hidden = true;
	};

	input.addEventListener("input", () => {
		clearTimeout(searchTimer);
		const q = input.value.trim();
		if (!q) return close();
		searchTimer = setTimeout(async () => {
			const seq = ++searchSeq;
			try {
				const prs = await api(`/api/prs/search?q=${encodeURIComponent(q)}`);
				if (seq !== searchSeq) return;
				const pinned = store.pinned();
				results.replaceChildren(
					...(prs.length
						? prs.map((pr) =>
								el(
									"li",
									{},
									el(
										"span",
										{ class: "result-title" },
										`#${pr.number} ${pr.title}`,
										el("span", { class: "muted" }, ` ${pr.author}`),
									),
									pinned.includes(pr.number)
										? el("span", { class: "muted" }, "Pinned")
										: button({
												label: "Add",
												iconName: "plus",
												onclick: () => {
													store.pin(pr.number);
													store.unhide(pr.number);
													input.value = "";
													close();
													loadPrs();
												},
											}),
								),
							)
						: [el("li", { class: "muted" }, "No open PRs match")]),
				);
				results.hidden = false;
			} catch (err) {
				results.replaceChildren(el("li", { class: "error" }, err.message));
				results.hidden = false;
			}
		}, 250);
	});
	input.addEventListener("keydown", (e) => e.key === "Escape" && close());
	document.addEventListener("click", (e) => {
		if (!e.target.closest(".search")) close();
	});
}

// worktrees

function renderWorktrees() {
	const rows = state.worktrees.map((w) => {
		const prOpen = w.pr?.state === "OPEN";
		const badges = [
			w.isMain && badge({ text: "main", tone: "info", iconName: "folder" }),
			w.missing &&
				badge({ text: "directory missing", tone: "bad", iconName: "alert" }),
			w.dirty > 0 &&
				badge({
					text: `${w.dirty} uncommitted`,
					tone: "warn",
					iconName: "pencil",
				}),
			w.pr &&
				badge({
					text: `PR #${w.pr.number} ${w.pr.state.toLowerCase()}`,
					tone: prOpen ? "good" : "neutral",
					iconName: prOpen ? "pr" : "merge",
				}),
			w.stale && badge({ text: "stale", tone: "bad", iconName: "clock" }),
		];
		const size = formatBytes(state.sizes[w.path]);
		const busy = state.busy.get(w.path);
		const actions = [];
		if (busy) {
			actions.push(
				el(
					"span",
					{ class: `status ${busy.tone}` },
					busy.tone === "working" && el("i", { class: "spinner" }),
					busy.label,
				),
			);
		} else {
			if (!w.missing)
				actions.push(claudeButton({ label: "Open in Claude", folder: w.path }));
			if (!w.isMain) {
				actions.push(
					button({
						label: "Deep remove",
						iconName: "trash",
						className: "danger-outline",
						onclick: () => removeWorktree(w),
					}),
				);
			}
		}
		return el(
			"div",
			{ class: `row ${busy ? "is-busy" : ""}` },
			el(
				"div",
				{ class: "row-main" },
				el(
					"span",
					{ class: "title" },
					icon("branch"),
					w.branch ?? `(detached ${w.head.slice(0, 8)})`,
				),
				el(
					"div",
					{ class: "meta" },
					el(
						"span",
						{ class: "muted mono" },
						w.path.replace(state.repoRoot, ".") || ".",
					),
					size && el("span", { class: "muted" }, size),
					w.lastCommit &&
						el("span", { class: "muted" }, `last commit ${ago(w.lastCommit)}`),
					badges,
				),
			),
			el("div", { class: "row-actions" }, actions),
		);
	});
	$("#worktrees").replaceChildren(...rows);
}

function worktreeList(items) {
	return el(
		"ul",
		{ class: "confirm-list" },
		items.map((w) =>
			el(
				"li",
				{},
				el("code", {}, w.path.replace(state.repoRoot, ".")),
				w.branch ? ` (branch ${w.branch})` : "",
			),
		),
	);
}

async function removeWorktree(w) {
	const body = el(
		"div",
		{},
		el(
			"p",
			{},
			"Runs git worktree remove --force, then git branch -D. The remote branch is untouched.",
		),
		worktreeList([w]),
		w.dirty > 0 &&
			el(
				"p",
				{ class: "error" },
				`${w.dirty} uncommitted changes will be lost.`,
			),
	);
	if (
		!(await confirmDialog({
			title: "Deep remove worktree?",
			body,
			okLabel: "Remove",
		}))
	)
		return;
	const result = await removeWithStatus({ w, requireClean: false });
	flash(result.detail, !result.ok);
	if (result.ok) celebrate({});
	await finishBusy();
}

function setBusy(path, label, tone) {
	state.busy.set(path, { label, tone });
	renderWorktrees();
}

async function removeWithStatus({ w, requireClean }) {
	setBusy(w.path, "Removing...", "working");
	try {
		const { steps } = await api("/api/worktrees/remove", {
			method: "POST",
			body: JSON.stringify({ path: w.path, requireClean }),
		});
		setBusy(w.path, "Removed", "done");
		return { ok: true, detail: steps.join("\n") };
	} catch (err) {
		setBusy(w.path, err.message, "failed");
		return { ok: false, detail: err.message };
	}
}

// Leaves the done/failed labels up briefly so the result is visible before rows disappear.
async function finishBusy() {
	await new Promise((r) => setTimeout(r, 1200));
	await loadWorktrees();
	state.busy.clear();
	renderWorktrees();
}

function setPruneButton({ label, progress }) {
	const button = $("#prune");
	const busy = label !== null;
	button.disabled = busy;
	button.classList.toggle("icon-btn", !busy);
	button.replaceChildren(
		...(busy
			? [el("i", { class: "spinner" }), label]
			: labeledIcon("scissors", "Auto-prune")),
	);
	const bar = $("#prune-progress");
	bar.hidden = progress === null;
	if (progress !== null) bar.value = progress;
}

async function runPrune() {
	setPruneButton({ label: "Checking...", progress: null });
	let preview;
	try {
		preview = await api("/api/worktrees/prune-preview");
	} catch (err) {
		setPruneButton({ label: null, progress: null });
		return flash(err.message, true);
	}
	setPruneButton({ label: null, progress: null });
	if (!preview.remove.length) {
		const extra = preview.skippedDirty.length
			? ` ${preview.skippedDirty.length} stale but dirty, left alone.`
			: "";
		return flash(`Nothing to prune.${extra}`);
	}
	const body = el(
		"div",
		{},
		el(
			"p",
			{},
			"Removes these worktrees and their local branches (PR merged/closed or directory missing):",
		),
		worktreeList(preview.remove),
		preview.skippedDirty.length > 0 &&
			el("p", { class: "muted" }, "Skipped, uncommitted changes:"),
		preview.skippedDirty.length > 0 && worktreeList(preview.skippedDirty),
	);
	if (
		!(await confirmDialog({
			title: `Prune ${preview.remove.length} worktree(s)?`,
			body,
			okLabel: "Prune",
		}))
	)
		return;

	const total = preview.remove.length;
	for (const w of preview.remove) setBusy(w.path, "Queued", "queued");
	const report = [];
	for (const [i, w] of preview.remove.entries()) {
		setPruneButton({
			label: `Pruning ${i + 1} of ${total}...`,
			progress: i / total,
		});
		// requireClean: the server rechecks, in case changes appeared after the preview.
		const result = await removeWithStatus({ w, requireClean: true });
		report.push(
			`${result.ok ? "OK" : "FAILED"} ${w.branch ?? w.path}: ${result.detail.replace(/\n/g, "; ")}`,
		);
	}
	for (const w of preview.skippedDirty)
		report.push(
			`SKIPPED ${w.branch ?? w.path}: ${w.dirty} uncommitted changes`,
		);
	setPruneButton({ label: "Refreshing...", progress: 1 });
	const anyFailed = report.some((line) => !line.startsWith("OK"));
	flash(report.join("\n"), anyFailed);
	if (!anyFailed) celebrate({});
	await finishBusy();
	setPruneButton({ label: null, progress: null });
}

async function loadWorktrees() {
	try {
		state.worktrees = await api("/api/worktrees");
		renderWorktrees();
	} catch (err) {
		$("#worktrees").replaceChildren(errorBox(err.message));
	}
	api("/api/worktrees/sizes")
		.then((sizes) => {
			state.sizes = sizes;
			renderWorktrees();
		})
		.catch(() => {});
}

// Linear

function renderLinear() {
	const target = $("#linear");
	const { linear } = state;
	if (!linear) return;
	if (linear.error === "no_key") {
		target.replaceChildren(
			el(
				"div",
				{ class: "notice" },
				el("p", {}, "No Linear API key."),
				el(
					"p",
					{ class: "muted" },
					"Create one in Linear: Settings, Security & access, Personal API keys. Paste it into:",
				),
				el("code", {}, "~/Source/MagicSchoolAi/magic-dev-center/.env"),
				el("pre", {}, "LINEAR_API_KEY=lin_api_..."),
				el(
					"p",
					{ class: "muted" },
					"Then restart the server: ./scripts/agent.sh restart",
				),
			),
		);
		return;
	}
	if (linear.error) {
		target.replaceChildren(errorBox(linear.error));
		return;
	}
	const groups = new Map();
	for (const issue of [...linear.issues].sort(
		(a, b) => b.state.position - a.state.position,
	)) {
		if (!groups.has(issue.state.name)) groups.set(issue.state.name, []);
		groups.get(issue.state.name).push(issue);
	}
	const sections = [...groups].map(([name, issues]) =>
		el(
			"div",
			{ class: "group" },
			el(
				"h3",
				{},
				icon("tickets"),
				name,
				el("span", { class: "count" }, issues.length),
			),
			issues.map((issue) => {
				const worktree = worktreeForTicket(issue.identifier);
				return el(
					"div",
					{ class: "row" },
					el(
						"div",
						{ class: "row-main" },
						el(
							"a",
							{
								href: issue.url,
								target: "_blank",
								rel: "noreferrer",
								class: "title",
							},
							`${issue.identifier} ${issue.title}`,
						),
						el(
							"div",
							{ class: "meta" },
							issue.priority > 0 &&
								badge({
									text: issue.priorityLabel,
									tone: issue.priority <= 2 ? "warn" : "neutral",
									iconName: "alert",
								}),
							issue.cycle &&
								badge({
									text: `Cycle ${issue.cycle.number}`,
									iconName: "refresh",
								}),
							worktree &&
								badge({
									text: "worktree",
									tone: "info",
									title: worktree.path,
									iconName: "folder",
								}),
							el("span", { class: "muted" }, ago(issue.updatedAt)),
						),
					),
					el(
						"div",
						{ class: "row-actions" },
						claudeButton({
							iconName: "play",
							label: worktree ? "Resume" : "Start work",
							folder: worktree?.path,
							prompt: `Start work on ${issue.identifier}: ${issue.title} (${issue.url}). Read the ticket and its comments first.`,
						}),
					),
				);
			}),
		),
	);
	target.replaceChildren(
		...(sections.length
			? sections
			: [el("p", { class: "muted" }, "No open tickets assigned.")]),
	);
}

async function loadLinear() {
	try {
		state.linear = await api("/api/linear");
	} catch (err) {
		state.linear = { error: err.message, issues: [] };
	}
	renderLinear();
}

// shell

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

function setupBunz() {
	let enabled = true;
	try {
		enabled = localStorage.getItem("mdc.bunz") !== "off";
	} catch {}
	const toggle = $("#bunz-toggle");
	toggle.checked = enabled;
	setBunzEnabled(enabled);
	startBunz();
	toggle.addEventListener("change", () => {
		setBunzEnabled(toggle.checked);
		try {
			localStorage.setItem("mdc.bunz", toggle.checked ? "on" : "off");
		} catch {}
	});
}

async function refreshAll() {
	$("#refresh").disabled = true;
	await Promise.all([
		loadServices(),
		loadWorktrees().then(() => Promise.all([loadPrs(), loadLinear()])),
	]);
	$("#updated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
	$("#refresh").disabled = false;
}

// Each .tab-view is one tab. Add a view (data-tab, data-label, data-tab-icon) to add a tab.
function setupTabs() {
	const views = [...document.querySelectorAll(".tab-view")];
	const nav = $("#tabs");
	if (!nav || views.length === 0) return;

	let current = views[0].dataset.tab;
	try {
		const saved = localStorage.getItem("mdc.tab");
		if (saved && views.some((view) => view.dataset.tab === saved)) current = saved;
	} catch {}

	function select(id, { focus = false } = {}) {
		for (const view of views) view.hidden = view.dataset.tab !== id;
		for (const btn of nav.querySelectorAll('[role="tab"]')) {
			const on = btn.dataset.tab === id;
			btn.setAttribute("aria-selected", on ? "true" : "false");
			btn.tabIndex = on ? 0 : -1;
			if (on && focus) btn.focus();
		}
		try {
			localStorage.setItem("mdc.tab", id);
		} catch {}
	}

	nav.replaceChildren(
		...views.map((view) => {
			const id = view.dataset.tab;
			view.setAttribute("aria-labelledby", `tab-btn-${id}`);
			return el(
				"button",
				{
					type: "button",
					class: "tab",
					id: `tab-btn-${id}`,
					role: "tab",
					"data-tab": id,
					"aria-controls": view.id,
					onclick: () => select(id),
				},
				icon(view.dataset.tabIcon),
				el("span", { class: "tab-label" }, view.dataset.label),
			);
		}),
	);

	nav.addEventListener("keydown", (event) => {
		const buttons = [...nav.querySelectorAll('[role="tab"]')];
		const index = buttons.findIndex(
			(btn) => btn.getAttribute("aria-selected") === "true",
		);
		if (index < 0) return;
		let next = index;
		if (event.key === "ArrowRight") next = (index + 1) % buttons.length;
		else if (event.key === "ArrowLeft")
			next = (index - 1 + buttons.length) % buttons.length;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = buttons.length - 1;
		else return;
		event.preventDefault();
		select(buttons[next].dataset.tab, { focus: true });
	});

	select(current);
}

async function init() {
	setupTabs();
	hydrateIcons();
	const meta = await api("/api/meta");
	state.repoRoot = meta.repoRoot;
	state.viewer = meta.viewer;
	setupSearch();
	$("#refresh").addEventListener("click", refreshAll);
	$("#show-hidden").addEventListener("click", () => {
		const btn = $("#show-hidden");
		const on = btn.getAttribute("aria-pressed") !== "true";
		btn.setAttribute("aria-pressed", on ? "true" : "false");
		btn.replaceChildren(
			...labeledIcon(on ? "eyeOff" : "eye", on ? "Showing hidden" : "Show hidden"),
		);
		renderPrs();
	});
	$("#prune").addEventListener("click", runPrune);
	setupBunz();
	await refreshAll();
	setInterval(refreshAll, REFRESH_MS);
}

init();

if ("serviceWorker" in navigator) {
	navigator.serviceWorker.register("/sw.js").catch(() => {});
}
