/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The landing page's moving parts: the cards that circle the headline (one agent among them
// waits to be approved), the feature map whose parts drift, lean toward the pointer, open a
// card and trace a whole task, the five steps from plan to checkout with a review card that
// lets a visitor Keep or Undo each change, the approval modes, the agents' status rows, the
// command strip's speed, and the download button's press. Everything that moves on its own
// stops under Reduce Motion. Served as plain JavaScript (build.mts strips the types).

import './page.mts';

const noMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** Runs `tick` every `ms` while motion is allowed and the tab is showing. */
function every(ms: number, tick: () => void): void {
	let timer: ReturnType<typeof setInterval> | undefined;
	const set = () => {
		clearInterval(timer);
		timer = noMotion.matches || document.hidden ? undefined : setInterval(tick, ms);
	};
	noMotion.addEventListener('change', set);
	document.addEventListener('visibilitychange', set);
	set();
}

/** Calls `frame` on every animation frame while `element` is on screen; under Reduce Motion once, and again when asked. */
function animate(element: HTMLElement, frame: (seconds: number, elapsed: number) => void): () => void {
	let shown = true;
	let request = 0;
	let last = 0;
	const step = (now: number) => {
		request = 0;
		const seconds = now / 1000;
		frame(seconds, Math.min(0.05, last ? seconds - last : 0));
		last = seconds;
		if (shown && !document.hidden && !noMotion.matches) {
			request = requestAnimationFrame(step);
		}
	};
	const start = () => {
		if (!request) {
			last = 0;
			request = requestAnimationFrame(step);
		}
	};
	new IntersectionObserver(entries => {
		shown = entries.some(entry => entry.isIntersecting);
		if (shown) {
			start();
		}
	}).observe(element);
	document.addEventListener('visibilitychange', start);
	noMotion.addEventListener('change', start);
	addEventListener('resize', start);
	start();
	return start;
}

// ---- Hero: sixteen cards on two rings, turning opposite ways; one agent waits to be approved ----

const orbit = document.querySelector<HTMLElement>('.orbit');
const hero = document.querySelector<HTMLElement>('.hero');
if (orbit && hero) {
	const cards = [...orbit.querySelectorAll<HTMLElement>('.orb')];
	const inner = 7;
	let turn = 0;
	let speed = 0.07;
	let lean = 0;
	let hovering = false;
	animate(orbit, (_seconds, elapsed) => {
		const width = orbit.clientWidth;
		const height = orbit.clientHeight;
		const wide = width > 1000;
		// The pointer's side of the hero speeds the rings up or turns them back; a card under it stops them.
		speed += ((hovering ? 0 : 0.07 + lean * 0.12) - speed) * Math.min(1, elapsed * 4);
		turn += speed * elapsed;
		cards.forEach((card, i) => {
			const outer = i >= inner;
			const count = outer ? cards.length - inner : inner;
			const angle = (outer ? i - inner : i) / count * Math.PI * 2 + (outer ? 0.35 - turn * 0.6 : turn - 0.5);
			const radiusX = wide ? (outer ? width * 0.56 : Math.min(width * 0.39, 580)) : (outer ? width * 0.6 : width * 0.34);
			const radiusY = wide ? (outer ? height * 0.47 : height * 0.36) : (outer ? height * 0.4 : height * 0.22);
			const x = width / 2 + radiusX * Math.cos(angle);
			const y = height * (wide ? 0.47 : 0.5) + radiusY * Math.sin(angle);
			// Cards fade as they near an edge, and are a little smaller at the top of a ring.
			const edge = Math.min(x, width - x, y + 30, height - y + 30);
			card.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) scale(${(0.9 + 0.1 * (Math.sin(angle) + 1) / 2).toFixed(3)})`;
			card.style.opacity = Math.max(0.16, Math.min(1, edge / 150)).toFixed(2);
		});
	});
	hero.addEventListener('pointermove', event => {
		const box = hero.getBoundingClientRect();
		lean = (event.clientX - box.left) / box.width * 2 - 1;
		hovering = !!(event.target as Element).closest('.orb');
	}, { passive: true });
	hero.addEventListener('pointerleave', () => {
		lean = 0;
		hovering = false;
	});

	// One agent at a time waits; a click approves it, and it shows as done for a while.
	const agents = cards.filter(card => card.dataset.agent !== undefined);
	const needDot = document.querySelector<HTMLElement>('[data-need-dot]');
	const needText = document.querySelector<HTMLElement>('[data-need-text]');
	const approvedAt = new Map<HTMLElement, number>();
	let beat = 0;
	let approved = 0;
	const show = () => {
		const waiting = agents[Math.floor(beat / 2) % agents.length];
		for (const card of agents) {
			const at = approvedAt.get(card);
			const done = at !== undefined && beat - at < 4;
			const need = !done && card === waiting;
			card.classList.toggle('need', need);
			card.dataset.state = done ? 'done' : need ? 'wait' : 'work';
			card.querySelector<HTMLElement>('[data-dot]')!.className = `sd ${card.dataset.state}`;
			card.querySelector<HTMLElement>('[data-note]')!.textContent = done ? 'approved' : need ? 'waits for you' : 'working';
			card.querySelector<HTMLElement>('[data-more]')!.textContent = done
				? 'Approved. Its changes are in Changes, beside its chat, to keep or undo.'
				: need ? 'It wants to run a command and waits for you. Click to allow it once.'
					: 'A spinner while it works. It asks before each edit and command.';
		}
		if (needDot && needText && approved) {
			needDot.className = 'sd done';
			needText.textContent = `${approved} approved. Nothing lands without you.`;
		}
	};
	orbit.addEventListener('click', event => {
		const card = (event.target as Element).closest<HTMLElement>('.orb[data-agent]');
		if (card?.dataset.state === 'wait') {
			approvedAt.set(card, beat);
			approved++;
			show();
		}
	});
	every(2600, () => {
		beat++;
		show();
	});
	show();
}

// ---- The feature map: parts drift and lean toward the pointer, a part opens a card, a task is traced ----

const map = document.querySelector<HTMLElement>('[data-map]');
const panel = document.querySelector<HTMLElement>('[data-map-panel]');
if (map && panel) {
	const nodes = [...map.querySelectorAll<HTMLElement>('.nd')];
	const lines = [...map.querySelectorAll<HTMLElement>('.ln')];
	const pulses = [...map.querySelectorAll<HTMLElement>('.pl')];
	const hubs = nodes.filter(node => node.classList.contains('hub'));
	const leaves = nodes.filter(node => node.classList.contains('leaf'));
	const tip = map.querySelector<HTMLElement>('.tip')!;
	const part = (name: string) => panel.querySelector<HTMLElement>(`[data-panel-${name}]`)!;
	const offsets = nodes.map(() => [0, 0]);
	let pointerX: number | undefined;
	let pointerY = 0;

	const redraw = animate(map, seconds => {
		const width = map.clientWidth;
		const height = map.clientHeight;
		if (!width) {
			return;
		}
		const at: number[][] = [];
		nodes.forEach((node, i) => {
			const n = Number(node.dataset.n);
			const baseX = Number(node.dataset.x) / 100 * width;
			const baseY = Number(node.dataset.y) / 100 * height;
			let targetX = 0;
			let targetY = 0;
			if (!noMotion.matches) {
				// The app's own mark barely moves, areas a little, parts the most.
				const reach = n === 0 ? 3 : n <= hubs.length ? 7 : 10;
				targetX = Math.sin(seconds * 0.5 + n * 1.7) * reach;
				targetY = Math.cos(seconds * 0.41 + n * 2.3) * reach;
				if (pointerX !== undefined && n !== 0) {
					const dx = pointerX - baseX;
					const dy = pointerY - baseY;
					const distance = Math.hypot(dx, dy);
					if (distance < 210 && distance > 1) {
						const pull = (1 - distance / 210) * 16;
						targetX += dx / distance * pull;
						targetY += dy / distance * pull;
					}
				}
			}
			const offset = offsets[i];
			offset[0] += (targetX - offset[0]) * 0.1;
			offset[1] += (targetY - offset[1]) * 0.1;
			node.style.transform = `translate(-50%, -50%) translate(${offset[0].toFixed(1)}px, ${offset[1].toFixed(1)}px)`;
			at[n] = [baseX + offset[0], baseY + offset[1]];
		});
		for (const line of lines) {
			const from = at[Number(line.dataset.a)];
			const to = at[Number(line.dataset.b)];
			const dx = to[0] - from[0];
			const dy = to[1] - from[1];
			line.style.width = `${Math.hypot(dx, dy).toFixed(1)}px`;
			line.style.transform = `translate(${from[0].toFixed(1)}px, ${from[1].toFixed(1)}px) rotate(${Math.atan2(dy, dx).toFixed(4)}rad)`;
		}
		pulses.forEach((pulse, i) => {
			const to = at[Number(pulse.dataset.hub) + 1];
			const along = noMotion.matches ? 0.5 : (seconds * 0.35 + i / pulses.length) % 1;
			pulse.style.transform = `translate(${(at[0][0] + (to[0] - at[0][0]) * along).toFixed(1)}px, ${(at[0][1] + (to[1] - at[0][1]) * along).toFixed(1)}px) translate(-50%, -50%)`;
		});
	});
	map.addEventListener('pointermove', event => {
		const box = map.getBoundingClientRect();
		pointerX = event.clientX - box.left;
		pointerY = event.clientY - box.top;
	}, { passive: true });

	// What is lit: one area and its parts, or, while a task is traced, the steps so far.
	type Step = readonly [number, number, string];
	let chosen = 0;
	let picked = false;
	let trace: { button: HTMLElement; name: string; steps: readonly Step[]; at: number } | undefined;
	let traceTimer: ReturnType<typeof setInterval> | undefined;
	const closeTip = () => {
		tip.hidden = true;
		leaves.forEach(leaf => leaf.setAttribute('aria-expanded', 'false'));
	};
	const light = () => {
		const done = trace ? trace.steps.slice(0, trace.at + 1) : [];
		const hubLit = (hub: number) => trace ? done.some(step => step[0] === hub) : hub === chosen;
		const leafLit = (hub: number, leaf: number) => trace ? done.some(step => step[0] === hub && step[1] === leaf) : hub === chosen;
		hubs.forEach((hub, i) => {
			hub.classList.toggle('lit', hubLit(i));
			hub.setAttribute('aria-pressed', String(!trace && i === chosen));
		});
		leaves.forEach(leaf => leaf.classList.toggle('lit', leafLit(Number(leaf.dataset.hub), Number(leaf.dataset.leaf))));
		lines.forEach(line => line.classList.toggle('lit', line.dataset.hub !== undefined && (line.dataset.leaf === undefined ? hubLit(Number(line.dataset.hub)) : leafLit(Number(line.dataset.hub), Number(line.dataset.leaf)))));
		pulses.forEach(pulse => pulse.classList.toggle('lit', hubLit(Number(pulse.dataset.hub))));
		const hub = hubs[trace ? trace.steps[trace.at][0] : chosen];
		part('title').textContent = trace ? trace.name : hub.textContent;
		part('body').textContent = trace ? trace.steps[trace.at][2] : hub.dataset.body ?? '';
		part('link').hidden = !!trace;
		part('link').setAttribute('href', hub.dataset.href ?? '');
		part('link-text').textContent = hub.dataset.link ?? '';
		part('clear').hidden = !trace;
		part('clear').textContent = trace ? `${trace.at + 1} of ${trace.steps.length} · Clear` : '';
		redraw();
	};
	const endTrace = () => {
		clearInterval(traceTimer);
		trace?.button.setAttribute('aria-pressed', 'false');
		trace = undefined;
	};
	const choose = (hub: number) => {
		endTrace();
		chosen = hub;
		picked = true;
		light();
	};
	hubs.forEach((hub, i) => {
		hub.addEventListener('click', () => { closeTip(); choose(i); });
		hub.addEventListener('pointerenter', () => { closeTip(); choose(i); });
	});
	const openTip = (leaf: HTMLElement) => {
		const hub = hubs[Number(leaf.dataset.hub)];
		const x = Number(leaf.dataset.x);
		const y = Number(leaf.dataset.y);
		closeTip();
		leaf.setAttribute('aria-expanded', 'true');
		tip.querySelector('[data-tip-hub]')!.textContent = hub.textContent;
		tip.querySelector('[data-tip-title]')!.textContent = leaf.textContent;
		tip.querySelector('[data-tip-how]')!.textContent = leaf.dataset.how ?? '';
		tip.querySelector('[data-tip-body]')!.textContent = leaf.dataset.body ?? '';
		tip.querySelector('[data-tip-link]')!.setAttribute('href', hub.dataset.href ?? '');
		tip.querySelector('[data-tip-link-text]')!.textContent = hub.dataset.link ?? '';
		// The card opens toward the middle of the map, so it never leaves it.
		tip.style.left = `${x}%`;
		tip.style.top = `${y}%`;
		tip.style.marginLeft = x > 60 ? '-306px' : '16px';
		tip.style.marginTop = y > 55 ? '-250px' : '-24px';
		tip.hidden = false;
	};
	for (const leaf of leaves) {
		leaf.addEventListener('pointerenter', () => openTip(leaf));
		leaf.addEventListener('focus', () => openTip(leaf));
		leaf.addEventListener('click', () => openTip(leaf));
	}
	map.addEventListener('pointerleave', () => {
		pointerX = undefined;
		closeTip();
	});
	map.addEventListener('keydown', event => {
		if (event.key === 'Escape') {
			closeTip();
		}
	});
	for (const button of document.querySelectorAll<HTMLElement>('[data-trace]')) {
		button.addEventListener('click', () => {
			const same = trace?.button === button;
			endTrace();
			closeTip();
			if (!same) {
				const steps = JSON.parse(button.dataset.trace ?? '[]') as Step[];
				const current = trace = { button, name: button.textContent ?? '', steps, at: noMotion.matches ? steps.length - 1 : 0 };
				button.setAttribute('aria-pressed', 'true');
				traceTimer = setInterval(() => {
					if (current.at >= steps.length - 1) {
						clearInterval(traceTimer);
						return;
					}
					current.at++;
					light();
				}, 1500);
			}
			light();
		});
	}
	part('clear').addEventListener('click', () => {
		endTrace();
		light();
	});
	// Until someone picks an area, the map goes round them on its own.
	every(2600, () => {
		if (!picked && !trace) {
			chosen = (chosen + 1) % hubs.length;
			light();
		}
	});
	light();
}

// ---- From plan to your checkout: a step shows its part of the stage ----

const steps = document.querySelector<HTMLElement>('[data-steps]');
if (steps) {
	const buttons = [...steps.querySelectorAll<HTMLButtonElement>('[data-step]')];
	const panes = [...steps.querySelectorAll<HTMLElement>('[data-pane]')];
	// A pane rises into place when a visitor switches to it, not when the page loads.
	const go = (step: number, swap = true) => {
		buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === step)));
		panes.forEach((pane, i) => {
			pane.hidden = i !== step;
			pane.classList.toggle('swap', swap && i === step);
		});
	};
	buttons.forEach((button, i) => button.addEventListener('click', () => go(i)));
	for (const button of steps.querySelectorAll<HTMLButtonElement>('[data-go]')) {
		button.addEventListener('click', () => {
			const step = Number(button.dataset.go);
			go(step);
			buttons[step].focus();
		});
	}
	go(0, false);
}

// ---- Review card: Keep or Undo each change; a simulation, so no model runs and nothing is sent ----

const review = document.querySelector<HTMLElement>('[data-try]');
if (review) {
	type Decision = 'keep' | 'undo';
	const rows = [...review.querySelectorAll<HTMLElement>('[data-change]')];
	const count = review.querySelector<HTMLElement>('[data-count]');
	const status = review.querySelector<HTMLElement>('[data-status]');
	const reset = review.querySelector<HTMLButtonElement>('[data-reset]');
	const live = review.querySelector<HTMLElement>('[data-live]');
	const decisions = new Map<HTMLElement, Decision>();
	const label = (row: HTMLElement) => row.dataset.change ?? '';
	const changes = (n: number) => `${n} ${n === 1 ? 'change' : 'changes'}`;

	const render = (): string => {
		const kept = rows.filter(row => decisions.get(row) === 'keep');
		const waiting = rows.filter(row => !decisions.has(row)).length;
		for (const row of rows) {
			const decision = decisions.get(row);
			row.dataset.decision = decision ?? 'waiting';
			for (const button of row.querySelectorAll<HTMLButtonElement>('button[data-decide]')) {
				button.setAttribute('aria-pressed', String(button.dataset.decide === decision));
			}
			const state = row.querySelector<HTMLElement>('[data-state]');
			if (state) {
				state.textContent = decision === 'keep' ? '· Kept' : decision === 'undo' ? '· Undone' : '';
			}
		}
		const where = kept.length ? `In your checkout: ${kept.map(label).join(', ')}.` : 'Nothing has landed in your checkout.';
		const text = `${where} ${waiting ? `${changes(waiting)} still waiting for you.` : 'Every change went through you.'}`;
		if (count) {
			count.textContent = waiting === rows.length ? `${changes(waiting)} to review` : waiting ? `${waiting} left to review` : 'All reviewed';
		}
		if (status) {
			status.textContent = text;
		}
		if (reset) {
			reset.hidden = decisions.size === 0;
		}
		return text;
	};

	review.addEventListener('click', event => {
		const button = (event.target as Element).closest<HTMLButtonElement>('button[data-decide]');
		const row = button?.closest<HTMLElement>('[data-change]');
		if (!button || !row) {
			return;
		}
		const decision = button.dataset.decide as Decision;
		// Pressing the choice already made takes it back, so a change is never stuck.
		let verb: string;
		if (decisions.get(row) === decision) {
			decisions.delete(row);
			verb = 'is waiting again';
		} else {
			decisions.set(row, decision);
			verb = decision === 'keep' ? 'kept' : 'undone';
		}
		const text = render();
		if (live) {
			live.textContent = `${label(row)} ${verb}. ${text}`;
		}
	});
	reset?.addEventListener('click', () => {
		decisions.clear();
		const text = render();
		if (live) {
			live.textContent = `Started over. ${text}`;
		}
		review.querySelector<HTMLButtonElement>('button[data-decide]')?.focus();
	});
	render();
}

// ---- Approval modes: what each does with an edit and with a command ----

const modes = document.querySelector<HTMLElement>('[data-modes]');
if (modes) {
	const buttons = [...modes.querySelectorAll<HTMLButtonElement>('[data-mode]')];
	for (const button of buttons) {
		button.addEventListener('click', () => {
			buttons.forEach(each => each.setAttribute('aria-pressed', String(each === button)));
			modes.querySelector('[data-edits]')!.textContent = button.dataset.edits ?? '';
			modes.querySelector('[data-commands]')!.textContent = button.dataset.commands ?? '';
		});
	}
}

// ---- Agents: the status rows take turns, and the line the agent is on moves down the file ----

const agentRows = [...document.querySelectorAll<HTMLElement>('[data-agents] .r')];
const followed = [...document.querySelectorAll<HTMLElement>('[data-follow] span')];
if (agentRows.length || followed.length) {
	const states = [['work', 'working'], ['wait', 'waits for you'], ['done', '+48 −6']];
	let beat = 0;
	every(2600, () => {
		beat++;
		agentRows.forEach((row, i) => {
			const [state, note] = states[(beat + i) % states.length];
			row.querySelector<HTMLElement>('.sd')!.className = `sd ${state}`;
			row.querySelector<HTMLElement>('.mono')!.textContent = note;
		});
		followed.forEach((line, i) => line.classList.toggle('on', i === beat % followed.length));
	});
}

// ---- Command strip: 40 pixels a second, whatever its width ----

const track = document.querySelector<HTMLElement>('.strip .track');
if (track) {
	const speed = () => track.style.setProperty('--marquee', `${Math.round(track.scrollWidth / 2 / 40)}s`);
	speed();
	addEventListener('resize', speed);
}

// ---- Download: the button says Starting… for a moment, and the SHA-256 link lights up ----

for (const button of document.querySelectorAll<HTMLAnchorElement>('a.dl')) {
	button.addEventListener('click', () => {
		const label = button.querySelector<HTMLElement>('.dl-label');
		if (!label || button.classList.contains('starting')) {
			return;
		}
		const original = label.textContent;
		label.textContent = 'Starting…';
		button.classList.add('starting');
		setTimeout(() => {
			label.textContent = original;
			button.classList.remove('starting');
		}, 600);
		const sha = document.querySelector<HTMLElement>('.sha-link');
		if (sha) {
			sha.classList.add('hi');
			setTimeout(() => sha.classList.remove('hi'), 2000);
		}
	});
}

// ---- Links to sections that moved ----

if (location.hash === '#features' || location.hash === '#tour') {
	location.replace('#map');
} else if (location.hash === '#watch') {
	location.replace('#agents');
}
