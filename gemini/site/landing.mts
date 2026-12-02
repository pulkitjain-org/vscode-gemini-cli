/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Pulkit Jain. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The landing page's moving parts: the dot field behind the headline, the review card that
// lets a visitor Keep or Undo each change an agent proposes, the showcase card's Dark · Light
// pill and Play button, the command strip's speed, and the download button's press. CSS
// transitions and IntersectionObserver do the rest. The dots stop under Reduce Motion. Served
// as plain JavaScript (build.mts strips the types).

import { pageTheme } from './page.mts';

const html = document.documentElement;
const noMotion = matchMedia('(prefers-reduced-motion: reduce)');
const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
const hero = document.querySelector<HTMLElement>('.hero');

// ---- The dot field: one canvas, dots that brighten and drift away from the pointer ----

const canvas = document.querySelector<HTMLCanvasElement>('.hero .dots');
const context = canvas?.getContext('2d');
if (hero && canvas && context) {
	interface Dot { x: number; y: number; ox: number; oy: number; glow: number }
	const gap = 26;
	const reach = 140;
	let dots: Dot[] = [];
	let width = 0;
	let height = 0;
	let pointerX = -9999;
	let pointerY = -9999;
	let color = '';
	let running = false;
	let visible = true;
	let ripple = 0;
	const readColor = () => {
		color = getComputedStyle(html).getPropertyValue('--dot').trim();
	};
	const layout = () => {
		const dpr = Math.min(devicePixelRatio || 1, 2);
		width = hero.clientWidth;
		height = hero.clientHeight;
		canvas.width = width * dpr;
		canvas.height = height * dpr;
		context.setTransform(dpr, 0, 0, dpr, 0, 0);
		dots = [];
		for (let y = gap / 2; y < height; y += gap) {
			for (let x = gap / 2; x < width; x += gap) {
				dots.push({ x, y, ox: 0, oy: 0, glow: 0 });
			}
		}
	};
	const draw = (): boolean => {
		context.clearRect(0, 0, width, height);
		let moving = false;
		const still = noMotion.matches;
		for (const dot of dots) {
			let targetX = 0;
			let targetY = 0;
			let targetGlow = 0;
			if (!still) {
				const dx = dot.x - pointerX;
				const dy = dot.y - pointerY;
				const distance = Math.hypot(dx, dy);
				if (distance < reach && distance > 0) {
					const force = 1 - distance / reach;
					targetX = dx / distance * 6 * force;
					targetY = dy / distance * 6 * force;
					targetGlow = force;
				} else if (ripple) {
					// Touch screens get a slow ripple from the centre instead of a pointer.
					const fromCentre = Math.hypot(dot.x - width / 2, dot.y - height * 0.4);
					const band = Math.abs(fromCentre - ripple);
					targetGlow = band < 60 ? (1 - band / 60) * 0.6 : 0;
				}
				// Ease toward the target, which settles in about 600ms.
				dot.ox += (targetX - dot.ox) * 0.12;
				dot.oy += (targetY - dot.oy) * 0.12;
				dot.glow += (targetGlow - dot.glow) * 0.12;
				if (Math.abs(dot.ox - targetX) > 0.05 || Math.abs(dot.oy - targetY) > 0.05 || Math.abs(dot.glow - targetGlow) > 0.01) {
					moving = true;
				}
			}
			context.globalAlpha = 1 + dot.glow * 1.6;
			context.fillStyle = color;
			context.beginPath();
			context.arc(dot.x + dot.ox, dot.y + dot.oy, 1 + dot.glow * 0.6, 0, Math.PI * 2);
			context.fill();
		}
		context.globalAlpha = 1;
		return moving;
	};
	let last = 0;
	const loop = (now: number) => {
		if (!running) {
			return;
		}
		// Rippling needs no more than 20 frames a second.
		if (ripple && now - last < 50) {
			requestAnimationFrame(loop);
			return;
		}
		last = now;
		if (ripple) {
			ripple = (ripple + 3) % (Math.max(width, height) * 0.7);
		}
		const moving = draw();
		if (moving || ripple) {
			requestAnimationFrame(loop);
		} else {
			running = false;
		}
	};
	const start = () => {
		if (!running && visible && !document.hidden && !noMotion.matches) {
			running = true;
			requestAnimationFrame(loop);
		}
	};
	readColor();
	layout();
	draw();
	if (!finePointer.matches) {
		ripple = 1;
		start();
	}
	hero.addEventListener('pointermove', event => {
		if (event.pointerType !== 'mouse') {
			return;
		}
		const box = hero.getBoundingClientRect();
		pointerX = event.clientX - box.left;
		pointerY = event.clientY - box.top;
		start();
	}, { passive: true });
	hero.addEventListener('pointerleave', () => {
		pointerX = pointerY = -9999;
		start();
	});
	addEventListener('resize', () => { layout(); draw(); });
	html.addEventListener('themechange', () => { readColor(); draw(); });
	noMotion.addEventListener('change', () => { draw(); start(); });
	document.addEventListener('visibilitychange', () => { if (!document.hidden) { start(); } });
	new IntersectionObserver(entries => {
		visible = entries.some(entry => entry.isIntersecting);
		if (visible) {
			start();
		} else {
			running = false;
		}
	}).observe(hero);
}

// ---- Review card: Keep or Undo each change; a simulation, so no model runs and nothing is sent ----

const review = document.querySelector<HTMLElement>('[data-try]');
if (review) {
	type Decision = 'keep' | 'undo';
	const rows = [...review.querySelectorAll<HTMLElement>('[data-change]')];
	const pips = [...review.querySelectorAll<HTMLElement>('[data-pip]')];
	const count = review.querySelector<HTMLElement>('[data-count]');
	const status = review.querySelector<HTMLElement>('[data-status]');
	const next = review.querySelector<HTMLElement>('[data-next]');
	const reset = review.querySelector<HTMLButtonElement>('[data-reset]');
	const live = review.querySelector<HTMLElement>('[data-live]');
	const decisions = new Map<HTMLElement, Decision>();
	const label = (row: HTMLElement) => row.dataset.change ?? '';
	const changes = (n: number) => `${n} ${n === 1 ? 'change' : 'changes'}`;

	const render = (): string => {
		const kept = rows.filter(row => decisions.get(row) === 'keep');
		const waiting = rows.filter(row => !decisions.has(row)).length;
		rows.forEach((row, i) => {
			const decision = decisions.get(row);
			row.dataset.decision = decision ?? 'waiting';
			if (pips[i]) {
				pips[i].dataset.decision = decision ?? 'waiting';
			}
			for (const button of row.querySelectorAll<HTMLButtonElement>('button[data-decide]')) {
				button.setAttribute('aria-pressed', String(button.dataset.decide === decision));
			}
			const state = row.querySelector<HTMLElement>('[data-state]');
			if (state) {
				state.textContent = decision === 'keep' ? 'Kept' : decision === 'undo' ? 'Undone' : '';
			}
		});
		const where = kept.length ? `In your checkout: ${kept.map(label).join(', ')}.` : 'Nothing has landed in your checkout.';
		const text = `${where} ${waiting ? `${changes(waiting)} still waiting for you.` : 'Every change went through you.'}`;
		if (count) {
			count.textContent = waiting === rows.length ? `${changes(waiting)} to review` : waiting ? `${waiting} left to review` : 'All reviewed';
		}
		if (status) {
			status.textContent = text;
		}
		if (next) {
			next.hidden = waiting > 0;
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

// ---- Showcase card: the Dark · Light pill swaps just that frame; Play runs the clip ----

for (const pill of document.querySelectorAll<HTMLElement>('.pill')) {
	const frame = pill.closest<HTMLElement>('[data-frame]')?.querySelector<HTMLElement>('.shot');
	const buttons = [...pill.querySelectorAll<HTMLButtonElement>('button[data-shot-theme]')];
	const mark = () => {
		const theme = frame?.dataset.shot ?? pageTheme();
		buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.shotTheme === theme)));
	};
	buttons.forEach(button => button.addEventListener('click', () => {
		if (!frame) {
			return;
		}
		const theme = button.dataset.shotTheme ?? 'dark';
		const swap = () => {
			frame.dataset.shot = theme;
			mark();
			frame.dispatchEvent(new CustomEvent('shotchange'));
		};
		if (noMotion.matches) {
			swap();
			return;
		}
		frame.style.opacity = '0';
		setTimeout(() => { swap(); frame.style.opacity = ''; }, 200);
	}));
	html.addEventListener('themechange', () => {
		// A frame the reader set by hand keeps its choice; the others follow the page.
		mark();
	});
	mark();
}

const play = document.querySelector<HTMLButtonElement>('.play');
if (play) {
	play.addEventListener('click', () => {
		const stage = play.closest<HTMLElement>('.stage');
		const frame = stage?.querySelector<HTMLElement>('.shot');
		const clip = play.dataset.clip;
		if (!stage || !frame || !clip) {
			return;
		}
		const theme = frame.dataset.shot ?? pageTheme();
		const video = document.createElement('video');
		video.controls = true;
		video.muted = true;
		video.playsInline = true;
		video.autoplay = true;
		video.poster = `media/showcase-${clip}-${theme}.webp`;
		video.src = `media/showcase-${clip}-${theme}.mp4`;
		video.setAttribute('aria-label', play.getAttribute('aria-label') ?? '');
		const track = document.createElement('track');
		track.kind = 'captions';
		track.srclang = 'en';
		track.label = 'No speech';
		track.src = 'media/silent.vtt';
		video.append(track);
		frame.replaceChildren(video);
		frame.style.aspectRatio = '';
		play.remove();
		void video.play().catch(() => undefined);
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

// ---- Links to sections that moved to the docs ----

if (location.hash === '#features' || location.hash === '#tour') {
	location.replace('docs/#all-features');
} else if (location.hash === '#watch') {
	location.replace('#agents');
}
