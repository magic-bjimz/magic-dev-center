const CHIPS = ["#c4a574", "#8a5a32", "#efe6d6", "#6b8f71", "#5c3b22"];
const rand = (min, max) => min + Math.random() * (max - min);

let fx = null;

function quiet() {
	return !fx;
}

function chips({ x, y, count = 16 }) {
	for (let i = 0; i < count; i++) {
		const angle = rand(-Math.PI, 0);
		const dist = rand(28, 90);
		const node = document.createElement("i");
		node.className = "chip";
		node.style.left = `${x}px`;
		node.style.top = `${y}px`;
		node.style.background = CHIPS[i % CHIPS.length];
		node.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
		node.style.setProperty("--dy", `${Math.sin(angle) * dist + 30}px`);
		node.style.setProperty("--spin", `${rand(-180, 180)}deg`);
		fx.append(node);
		node.addEventListener("animationend", () => node.remove());
	}
}

function swing() {
	const bun = document.querySelector(".bun");
	if (!bun) return;
	bun.classList.remove("is-chopping");
	void bun.offsetWidth;
	bun.classList.add("is-chopping");
	bun.addEventListener("animationend", () => bun.classList.remove("is-chopping"), { once: true });
}

export function startBunz() {
	fx = document.createElement("div");
	fx.id = "bunz-fx";
	fx.setAttribute("aria-hidden", "true");
	document.body.append(fx);
	document.querySelector(".bun-btn")?.addEventListener("click", () => {
		if (quiet()) return;
		const rect = document.querySelector(".bun").getBoundingClientRect();
		swing();
		chips({ x: rect.right - 8, y: rect.top + 10, count: 10 });
	});
}

export function fellRows(rows) {
	if (quiet() || !rows.length) return;
	swing();
	const first = rows[0].getBoundingClientRect();
	chips({ x: first.left + 36, y: first.top + first.height / 2, count: 8 + Math.min(rows.length, 4) * 4 });
}
