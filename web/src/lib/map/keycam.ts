/**
 * Kamera peta yang digerakkan tombol yang ditahan, seperti kamera permainan tampak atas.
 *
 * Satu putaran requestAnimationFrame membaca himpunan tombol yang sedang ditahan, menghitung
 * kecepatan sasaran, mendekatinya secara eksponensial (melaju saat ditekan, meluncur saat dilepas),
 * lalu menulis posisi kamera sekali per bingkai. Putaran berhenti sendiri begitu tidak ada tombol
 * yang ditahan dan kecepatan sudah habis.
 *
 * Modul ini tidak mengimpor pustaka peta: kamera dicapai lewat `CameraTarget`, sehingga bagian
 * hitungannya murni dan bisa diuji tanpa peramban.
 */
import { keyContext, keyInput, routeKey, type KeyInput } from '../keys';

export type CamAction = 'left' | 'right' | 'up' | 'down' | 'zoomIn' | 'zoomOut';

/** Tetapan gerak. Kecepatan geser dalam piksel layar per detik, zoom dalam tingkat per detik. */
export const CAM = {
	pan: 640,
	panFine: 140,
	/** gerak dikurangi: laju tetap yang sedang, tanpa percepatan dan tanpa luncuran */
	panReduced: 420,
	zoom: 1.8,
	zoomFine: 0.45,
	zoomReduced: 1.2,
	/** tetapan waktu (detik) menuju kecepatan sasaran selama tombol ditahan */
	tauAccel: 0.09,
	tauAccelFine: 0.06,
	/** tetapan waktu (detik) meluncur berhenti setelah tombol dilepas */
	tauRelease: 0.14,
	tauReleaseFine: 0.08,
	/** tekanan yang lebih singkat dari ini tetap dihitung selama ini, supaya satu ketukan selalu menggeser sama jauh */
	minPressMs: 90,
	/** batas selang antarbingkai (detik): tab yang tersendat tidak boleh melempar peta */
	maxDt: 0.05,
	/** di bawah laju ini (px/detik, tingkat/detik) gerak dianggap selesai */
	stopPan: 2,
	stopZoom: 0.005
} as const;

export interface CamVelocity {
	/** px/detik di layar; positif = pandangan bergeser ke kanan */
	vx: number;
	/** px/detik di layar; positif = pandangan bergeser ke bawah */
	vy: number;
	/** tingkat zoom per detik; positif = memperbesar */
	vz: number;
}

export interface CamInput {
	x: number;
	y: number;
	z: number;
	/** mode halus (Alt) */
	fine: boolean;
	/** pengguna meminta gerak dikurangi */
	reduced: boolean;
}

export interface CamStep {
	v: CamVelocity;
	/** perpindahan selama selang ini: piksel layar dan tingkat zoom */
	dx: number;
	dy: number;
	dz: number;
	/** tidak ada masukan dan kecepatan sudah habis */
	idle: boolean;
}

export const CAM_REST: CamVelocity = { vx: 0, vy: 0, vz: 0 };

/**
 * Arah dari tombol yang ditahan. Tombol berlawanan saling meniadakan; arah diagonal dinormalkan
 * supaya lajunya sama dengan laju lurus.
 */
export function directionOf(actions: Iterable<CamAction>): { x: number; y: number; z: number } {
	let x = 0;
	let y = 0;
	let z = 0;
	const seen = new Set(actions);
	if (seen.has('right')) x += 1;
	if (seen.has('left')) x -= 1;
	if (seen.has('down')) y += 1;
	if (seen.has('up')) y -= 1;
	if (seen.has('zoomIn')) z += 1;
	if (seen.has('zoomOut')) z -= 1;
	if (x !== 0 && y !== 0) {
		x *= Math.SQRT1_2;
		y *= Math.SQRT1_2;
	}
	return { x, y, z };
}

/** Satu sumbu: mendekati `target` secara eksponensial selama `dt`. Perpindahannya integral tepat dari kurva itu. */
function approach(v: number, target: number, tau: number, dt: number): { v: number; d: number } {
	if (!(tau > 0)) return { v: target, d: target * dt };
	const e = Math.exp(-dt / tau);
	return { v: target + (v - target) * e, d: target * dt + (v - target) * tau * (1 - e) };
}

/**
 * Memajukan kecepatan kamera selama `dtS` detik. Karena perpindahan dihitung dari integral kurvanya
 * (bukan kecepatan akhir × selang), jarak tempuh tidak bergantung pada laju bingkai layar.
 */
export function stepCamera(v: CamVelocity, input: CamInput, dtS: number): CamStep {
	const dt = Math.min(Math.max(0, dtS), CAM.maxDt);
	const pan = input.fine ? CAM.panFine : input.reduced ? CAM.panReduced : CAM.pan;
	const zoom = input.fine ? CAM.zoomFine : input.reduced ? CAM.zoomReduced : CAM.zoom;
	const accel = input.reduced ? 0 : input.fine ? CAM.tauAccelFine : CAM.tauAccel;
	const release = input.reduced ? 0 : input.fine ? CAM.tauReleaseFine : CAM.tauRelease;

	const ax = approach(v.vx, input.x * pan, input.x !== 0 ? accel : release, dt);
	const ay = approach(v.vy, input.y * pan, input.y !== 0 ? accel : release, dt);
	const az = approach(v.vz, input.z * zoom, input.z !== 0 ? accel : release, dt);

	const noInput = input.x === 0 && input.y === 0 && input.z === 0;
	if (noInput && Math.hypot(ax.v, ay.v) < CAM.stopPan && Math.abs(az.v) < CAM.stopZoom) {
		return { v: { ...CAM_REST }, dx: 0, dy: 0, dz: 0, idle: true };
	}
	return { v: { vx: ax.v, vy: ay.v, vz: az.v }, dx: ax.d, dy: ay.d, dz: az.d, idle: false };
}

/**
 * Kamera tertahan di tepi pada satu sumbu: perpindahan yang terjadi kurang dari separuh yang diminta
 * (atau berlawanan arah). Kecepatan sumbu itu lalu dinolkan supaya tidak ada dorongan tersembunyi ke
 * arah tembok, sementara sumbu lainnya tetap bisa bergeser menyusuri tepi.
 */
export function hitWall(wanted: number, moved: number): boolean {
	if (wanted === 0) return false;
	return moved * Math.sign(wanted) < Math.abs(wanted) * 0.5;
}

export function clampZoom(zoom: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, zoom));
}

/**
 * Tindakan kamera untuk sebuah tombol, atau null. Karakter yang tercetak dipakai lebih dulu supaya
 * tata letak papan ketik apa pun bekerja; posisi tombol (`code`) hanya dipakai bersama Alt, karena
 * Option di macOS mengganti karakter "=" dan "-".
 */
export function actionForKey(key: string, code: string, alt: boolean): CamAction | null {
	switch (key) {
		case 'ArrowLeft':
			return 'left';
		case 'ArrowRight':
			return 'right';
		case 'ArrowUp':
			return 'up';
		case 'ArrowDown':
			return 'down';
		case '+':
		case '=':
			return 'zoomIn';
		case '-':
		case '_':
			return 'zoomOut';
	}
	if (alt) {
		if (code === 'Equal' || code === 'NumpadAdd') return 'zoomIn';
		if (code === 'Minus' || code === 'NumpadSubtract') return 'zoomOut';
	}
	return null;
}

/** Nama tombol yang dipakai untuk bertanya ke perutean papan ketik, apa pun karakter yang sebenarnya terketik. */
const ROUTE_KEY: Record<CamAction, string> = {
	left: 'ArrowLeft',
	right: 'ArrowRight',
	up: 'ArrowUp',
	down: 'ArrowDown',
	zoomIn: '+',
	zoomOut: '-'
};

/** Peta memiliki tombol ini menurut perutean papan ketik aplikasi (lihat lib/keys.ts). */
export function mapOwnsKey(input: KeyInput, target: EventTarget | null, action: CamAction): boolean {
	return routeKey({ ...input, key: ROUTE_KEY[action] }, keyContext(target)) === 'map';
}

/** Bagian kamera peta yang dipakai di sini. Koordinat layar dalam piksel CSS. */
export interface CameraTarget {
	getCenter(): { lng: number; lat: number };
	getZoom(): number;
	getMinZoom(): number;
	getMaxZoom(): number;
	project(at: { lng: number; lat: number }): { x: number; y: number };
	unproject(at: [number, number]): { lng: number; lat: number };
	/** Memindahkan kamera seketika; batas wilayah dan batas zoom diterapkan oleh peta. */
	jumpTo(center: { lng: number; lat: number }, zoom: number): void;
}

type Listen = (type: string, fn: (e: never) => void) => void;

export interface KeyCameraOptions {
	target: CameraTarget;
	/** peta memiliki tombol ini sekarang; bawaan bertanya ke perutean papan ketik aplikasi */
	owns?: (input: KeyInput, target: EventTarget | null, action: CamAction) => boolean;
	reduced?: boolean;
	/** putaran bingkai mulai (true) atau berhenti (false) */
	onActive?: (active: boolean) => void;
	/** mode halus menyala atau padam */
	onFine?: (fine: boolean) => void;
	/** pengganti untuk pengujian */
	win?: { addEventListener: Listen; removeEventListener: Listen };
	doc?: { addEventListener: Listen; removeEventListener: Listen; visibilityState?: string };
	raf?: (cb: () => void) => number;
	caf?: (handle: number) => void;
	now?: () => number;
}

export interface KeyCamera {
	/** Menahan atau melepas satu tindakan dari tombol di layar (penunjuk), pada kurva yang sama dengan papan ketik. */
	hold(action: CamAction, on: boolean, fine?: boolean): void;
	setReducedMotion(reduced: boolean): void;
	/** Membuang sisa kecepatan; dipanggil sebelum gerak kamera yang dipicu program. */
	cancelMomentum(): void;
	/** Menahan kamera selama pengguna menyeret peta; tombol yang ditahan tetap diingat. */
	pause(on: boolean): void;
	/** Menahan kamera sebentar, mis. setelah roda tetikus. */
	pauseFor(ms: number): void;
	/** Ada tombol gerak yang sedang ditahan: gerak yang dipicu program tidak boleh dimulai. */
	busy(): boolean;
	destroy(): void;
}

interface Hold {
	action: CamAction;
	downAt: number;
	/** null = masih ditahan */
	upAt: number | null;
	/** tombol papan ketik: masukan aslinya, untuk dirutekan ulang bila fokus berpindah */
	input: KeyInput | null;
}

export function createKeyCamera(o: KeyCameraOptions): KeyCamera {
	const t = o.target;
	const owns = o.owns ?? mapOwnsKey;
	const win = o.win ?? (window as unknown as NonNullable<KeyCameraOptions['win']>);
	const doc = o.doc ?? (document as unknown as NonNullable<KeyCameraOptions['doc']>);
	const raf = o.raf ?? ((cb: () => void) => requestAnimationFrame(cb));
	const caf = o.caf ?? ((h: number) => cancelAnimationFrame(h));
	const now = o.now ?? (() => performance.now());

	const holds = new Map<string, Hold>();
	let v: CamVelocity = { ...CAM_REST };
	let handle: number | null = null;
	let last = 0;
	let active = false;
	let reduced = o.reduced ?? false;
	let keyFine = false;
	let buttonFine = false;
	let fineShown = false;
	/** Alt dipakai bersama tombol kamera selama tekanan Alt ini */
	let altChord = false;
	let paused = false;
	let pausedUntil = 0;
	let dead = false;

	const fine = (): boolean => keyFine || buttonFine;

	function syncFine(): void {
		const f = fine();
		if (f === fineShown) return;
		fineShown = f;
		o.onFine?.(f);
	}

	function setActive(on: boolean): void {
		if (active === on) return;
		active = on;
		o.onActive?.(on);
	}

	function start(): void {
		if (dead || handle !== null) return;
		last = now();
		setActive(true);
		handle = raf(frame);
	}

	function halt(): void {
		if (handle !== null) caf(handle);
		handle = null;
		v = { ...CAM_REST };
		setActive(false);
	}

	function apply(s: CamStep): void {
		const c0 = t.getCenter();
		const z0 = t.getZoom();
		let center = c0;
		if (s.dx !== 0 || s.dy !== 0) {
			const p = t.project(c0);
			center = t.unproject([p.x + s.dx, p.y + s.dy]);
		}
		const zoom = clampZoom(z0 + s.dz, t.getMinZoom(), t.getMaxZoom());
		t.jumpTo(center, zoom);
		const c1 = t.getCenter();
		if (s.dx !== 0 && hitWall(center.lng - c0.lng, c1.lng - c0.lng)) v.vx = 0;
		if (s.dy !== 0 && hitWall(center.lat - c0.lat, c1.lat - c0.lat)) v.vy = 0;
		if (s.dz !== 0 && Math.abs(t.getZoom() - z0) < 1e-9) v.vz = 0;
	}

	function frame(): void {
		handle = null;
		if (dead) return;
		const at = now();
		const dt = (at - last) / 1000;
		last = at;
		for (const [id, h] of holds) {
			if (h.upAt !== null && at >= Math.max(h.upAt, h.downAt + CAM.minPressMs)) holds.delete(id);
		}
		if (holds.size === 0) {
			buttonFine = false;
			syncFine();
		}
		if (paused || at < pausedUntil) {
			v = { ...CAM_REST };
			if (holds.size > 0) handle = raf(frame);
			else setActive(false);
			return;
		}
		const dir = directionOf([...holds.values()].map((h) => h.action));
		const s = stepCamera(v, { ...dir, fine: fine(), reduced }, dt);
		v = s.v;
		if (s.dx !== 0 || s.dy !== 0 || s.dz !== 0) apply(s);
		if (holds.size === 0 && s.idle) setActive(false);
		else handle = raf(frame);
	}

	function press(id: string, action: CamAction, input: KeyInput | null): void {
		const h = holds.get(id);
		if (h && h.upAt === null && h.action === action) return;
		holds.set(id, { action, downAt: now(), upAt: null, input });
		start();
	}

	function release(id: string): void {
		const h = holds.get(id);
		if (h && h.upAt === null) h.upAt = now();
	}

	/** Semua tombol dianggap terlepas dan kamera berhenti di tempat (jendela kehilangan fokus, tab disembunyikan). */
	function drop(): void {
		holds.clear();
		keyFine = false;
		buttonFine = false;
		altChord = false;
		syncFine();
		halt();
	}

	/** macOS tidak mengirim keyup untuk tombol yang dilepas selagi Cmd ditekan; tombol yang masih ditahan mulai lagi lewat pengulangannya. */
	function releaseKeys(): void {
		for (const [id, h] of holds) if (h.input) release(id);
	}

	const holding = (): boolean => [...holds.values()].some((h) => h.upAt === null);
	const holdId = (e: KeyboardEvent): string => e.code || `key:${e.key}`;
	const altOf = (e: KeyboardEvent): boolean => e.altKey && !e.ctrlKey && !e.metaKey;

	function onKeyDown(e: KeyboardEvent): void {
		keyFine = altOf(e);
		syncFine();
		if (e.key === 'Meta') return releaseKeys();
		if (e.key === 'Alt' && holding()) {
			// Alt ditekan di tengah gerak: tekanan ini juga milik kamera
			altChord = true;
			e.preventDefault();
		}
		if (e.key === 'Alt' || e.key === 'AltGraph') return;
		const action = actionForKey(e.key, e.code, e.altKey);
		if (!action) return;
		const input = keyInput(e);
		if (!owns(input, e.target, action)) {
			release(holdId(e));
			return;
		}
		// Alt+kiri/kanan adalah Mundur/Maju di peramban: batalkan selama peta yang mengambil tombolnya
		e.preventDefault();
		if (e.altKey) altChord = true;
		press(holdId(e), action, { ...input, defaultPrevented: false });
	}

	function onKeyUp(e: KeyboardEvent): void {
		keyFine = altOf(e);
		syncFine();
		if (e.key === 'Alt') {
			// Alt yang dilepas sendirian memindahkan fokus ke menu peramban di Windows dan Linux
			if (altChord) e.preventDefault();
			altChord = false;
			return;
		}
		if (e.key === 'Meta') return releaseKeys();
		release(holdId(e));
	}

	/** Fokus pindah selagi tombol ditahan: tombol yang kini bukan milik peta dilepas, kamera meluncur berhenti. */
	function onFocusIn(e: FocusEvent): void {
		for (const [id, h] of holds) {
			if (h.input && h.upAt === null && !owns(h.input, e.target, h.action)) release(id);
		}
	}

	function onVisibility(): void {
		if (doc.visibilityState === 'hidden') drop();
	}

	win.addEventListener('keydown', onKeyDown as (e: never) => void);
	win.addEventListener('keyup', onKeyUp as (e: never) => void);
	win.addEventListener('focusin', onFocusIn as (e: never) => void);
	win.addEventListener('blur', drop as (e: never) => void);
	doc.addEventListener('visibilitychange', onVisibility as (e: never) => void);

	return {
		hold(action, on, fineMode = false) {
			if (dead) return;
			const id = `button:${action}`;
			if (on) {
				buttonFine = fineMode;
				if (fineMode) altChord = true;
				syncFine();
				press(id, action, null);
			} else {
				release(id);
			}
		},
		setReducedMotion(next) {
			reduced = next;
		},
		cancelMomentum() {
			v = { ...CAM_REST };
			// ketukan yang masih menghabiskan `minPressMs` ikut dibuang; yang masih ditahan tetap berlaku
			for (const [id, h] of holds) if (h.upAt !== null) holds.delete(id);
		},
		pause(on) {
			paused = on;
			if (on) v = { ...CAM_REST };
			else if (holds.size > 0) start();
		},
		pauseFor(ms) {
			pausedUntil = Math.max(pausedUntil, now() + ms);
			v = { ...CAM_REST };
		},
		busy: holding,
		destroy() {
			dead = true;
			holds.clear();
			halt();
			win.removeEventListener('keydown', onKeyDown as (e: never) => void);
			win.removeEventListener('keyup', onKeyUp as (e: never) => void);
			win.removeEventListener('focusin', onFocusIn as (e: never) => void);
			win.removeEventListener('blur', drop as (e: never) => void);
			doc.removeEventListener('visibilitychange', onVisibility as (e: never) => void);
		}
	};
}
