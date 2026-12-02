const PATHS = {
	refresh:
		'<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
	axe: '<path d="m14 12-8.5 8.5a2.12 2.12 0 1 1-3-3L11 9"/><path d="M15 13 9 7l4-4 6 6h3a1 1 0 0 1 1 1v1a1 1 0 0 1-1 1h-1"/>',
	tree: '<path d="M12 22v-7"/><path d="M7 15h10c-.4-2.6-2-4.4-5-8-3 3.6-4.6 5.4-5 8Z"/>',
	alert:
		'<path d="m21.7 18-8-14a2 2 0 0 0-3.5 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3"/><path d="M12 9v4M12 17h.01"/>',
	pencil: '<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
	lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
	plus: '<path d="M12 5v14M5 12h14"/>',
	x: '<path d="M18 6 6 18M6 6l12 12"/>',
};

export function icon(name) {
	const span = document.createElement("span");
	span.className = "icon";
	span.setAttribute("aria-hidden", "true");
	span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] ?? ""}</svg>`;
	return span;
}

export function hydrateIcons(root = document) {
	for (const node of root.querySelectorAll("[data-icon]")) node.replaceWith(icon(node.dataset.icon));
}
