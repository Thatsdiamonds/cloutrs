import { afterEach, describe, expect, it, vi } from 'vitest';
import { noteInteraction, setMapKeysActive } from '../src/lib/keys';
import { actionForKey, CAM, CAM_REST, clampZoom, createKeyCamera, directionOf, hitWall, mapOwnsKey, stepCamera, type CamInput, type CamVelocity, type KeyCameraOptions } from '../src/lib/map/keycam';

const input = (o: Partial<CamInput> = {}): CamInput => ({ x: 0, y: 0, z: 0, fine: false, reduced: false, ...o });

function run(seconds: number, dt: number, i: CamInput, from: CamVelocity = CAM_REST) {
	let v = from;
	let x = 0;
	let z = 0;
	for (let k = 0; k < Math.round(seconds / dt); k++) {
		const s = stepCamera(v, i, dt);
		v = s.v;
		x += s.dx;
		z += s.dz;
	}
	return { v, x, z };
}

describe('kamera: kecepatan', () => {
	it('jarak tempuh tidak bergantung pada laju bingkai', () => {
		const a = run(1, 1 / 60, input({ x: 1, z: 1 }));
		const b = run(1, 1 / 144, input({ x: 1, z: 1 }));
		expect(Math.abs(a.x - b.x)).toBeLessThan(0.01);
		expect(Math.abs(a.z - b.z)).toBeLessThan(1e-6);
		expect(a.x).toBeGreaterThan(CAM.pan * 0.85);
		expect(a.x).toBeLessThan(CAM.pan);
	});

	it('melaju berangsur lalu meluncur berhenti', () => {
		const first = stepCamera(CAM_REST, input({ x: 1 }), 1 / 60);
		expect(first.v.vx).toBeGreaterThan(0);
		expect(first.v.vx).toBeLessThan(CAM.pan * 0.3);
		const cruising = run(1, 1 / 60, input({ x: 1 }));
		const after = stepCamera(cruising.v, input(), 1 / 60);
		expect(after.dx).toBeGreaterThan(0);
		expect(after.idle).toBe(false);
		const stopped = run(2, 1 / 60, input(), cruising.v);
		expect(stopped.v).toEqual(CAM_REST);
	});

	it('diagonal tidak lebih cepat daripada lurus dan tombol berlawanan saling meniadakan', () => {
		const d = directionOf(['right', 'up']);
		expect(Math.hypot(d.x, d.y)).toBeCloseTo(1, 10);
		expect(directionOf(['left', 'right', 'zoomIn', 'zoomOut'])).toEqual({ x: 0, y: 0, z: 0 });
	});

	it('mode halus di tengah gerak menurunkan laju tanpa lompatan', () => {
		const fast = run(1, 1 / 60, input({ x: 1, z: 1 }));
		const next = stepCamera(fast.v, input({ x: 1, z: 1, fine: true }), 1 / 60);
		expect(next.v.vx).toBeLessThan(fast.v.vx);
		expect(next.v.vx).toBeGreaterThan(CAM.panFine);
		const slow = run(1, 1 / 60, input({ x: 1, z: 1, fine: true }), fast.v);
		expect(slow.v.vx).toBeCloseTo(CAM.panFine, 1);
		expect(slow.v.vz).toBeCloseTo(CAM.zoomFine, 2);
	});

	it('gerak dikurangi: laju tetap sejak awal dan berhenti seketika', () => {
		expect(stepCamera(CAM_REST, input({ x: 1, reduced: true }), 0.01).v.vx).toBe(CAM.panReduced);
		expect(stepCamera({ vx: CAM.panReduced, vy: 0, vz: 0 }, input({ reduced: true }), 0.01).idle).toBe(true);
	});

	it('selang yang panjang dibatasi', () => {
		expect(stepCamera(CAM_REST, input({ x: 1 }), 5)).toEqual(stepCamera(CAM_REST, input({ x: 1 }), CAM.maxDt));
	});
});

describe('kamera: batas dan tombol', () => {
	it('mengenali tepi dan menjepit zoom', () => {
		expect(hitWall(10, 0)).toBe(true);
		expect(hitWall(-10, -9.9)).toBe(false);
		expect(hitWall(10, -1)).toBe(true);
		expect(hitWall(0, 0)).toBe(false);
		expect(clampZoom(15, 4, 13)).toBe(13);
		expect(clampZoom(2, 4, 13)).toBe(4);
	});

	it('mencocokkan karakter, dan posisi tombol hanya bersama Alt', () => {
		expect(actionForKey('+', 'Equal', false)).toBe('zoomIn');
		expect(actionForKey('_', 'Minus', false)).toBe('zoomOut');
		expect(actionForKey('≠', 'Equal', true)).toBe('zoomIn');
		expect(actionForKey('´', 'Equal', false)).toBeNull();
		expect(actionForKey('a', 'KeyA', false)).toBeNull();
	});
});

/** Peta datar 1 derajat = 100 piksel dengan batas bujur, dan jam serta bingkai yang dijalankan tangan. */
function rig(more: Partial<KeyCameraOptions> = {}, maxLng = 1000) {
	let now = 0;
	let cb: (() => void) | null = null;
	const cam = { lng: 0, lat: 0, zoom: 7 };
	const on: Record<string, (e: unknown) => void> = {};
	const bus = { addEventListener: (t: string, f: (e: never) => void) => void (on[t] = f as (e: unknown) => void), removeEventListener: (t: string) => void delete on[t] };
	const onActive = vi.fn();
	const keycam = createKeyCamera({
		target: {
			getCenter: () => ({ lng: cam.lng, lat: cam.lat }),
			getZoom: () => cam.zoom,
			getMinZoom: () => 4,
			getMaxZoom: () => 13,
			project: (c) => ({ x: c.lng * 100, y: -c.lat * 100 }),
			unproject: ([x, y]) => ({ lng: x / 100, lat: -y / 100 }),
			jumpTo: (c, z) => {
				cam.lng = Math.min(maxLng, c.lng);
				cam.lat = c.lat;
				cam.zoom = z;
			}
		},
		owns: () => true,
		win: bus,
		doc: { ...bus, visibilityState: 'hidden' },
		raf: (f) => ((cb = f), 1),
		caf: () => (cb = null),
		now: () => now,
		onActive,
		...more
	});
	const frames = (n: number) => {
		for (let i = 0; i < n && cb; i++) {
			now += 1000 / 60;
			const f = cb;
			cb = null;
			f();
		}
	};
	const key = (type: 'keydown' | 'keyup', k: string, code = k, alt = false, meta = false) => {
		const e = { key: k, code, altKey: alt, ctrlKey: false, metaKey: meta, shiftKey: false, defaultPrevented: false, isComposing: false, target: null, preventDefault: vi.fn() };
		on[type](e);
		return e;
	};
	return { cam, on, keycam, frames, key, onActive, running: () => cb !== null };
}

describe('kamera: tombol yang ditahan', () => {
	it('bergerak selama ditahan lalu putarannya berhenti sendiri', () => {
		const r = rig();
		expect(r.key('keydown', 'ArrowRight').preventDefault).toHaveBeenCalled();
		r.frames(60);
		expect(r.cam.lng).toBeGreaterThan(5);
		r.key('keyup', 'ArrowRight');
		r.frames(300);
		expect(r.running()).toBe(false);
		expect(r.onActive.mock.calls).toEqual([[true], [false]]);
	});

	it('zoom tetap di pusat peta dan berhenti di batas', () => {
		const r = rig();
		r.key('keydown', '+', 'Equal');
		r.frames(600);
		expect(r.cam).toEqual({ lng: 0, lat: 0, zoom: 13 });
	});

	it('di tepi wilayah tidak bergetar dan langsung berbalik', () => {
		const r = rig({}, 1);
		r.key('keydown', 'ArrowRight');
		r.frames(120);
		expect(r.cam.lng).toBe(1);
		r.frames(5);
		expect(r.cam.lng).toBe(1);
		r.key('keyup', 'ArrowRight');
		r.key('keydown', 'ArrowLeft');
		r.frames(8);
		expect(r.cam.lng).toBeLessThan(1);
	});

	it('kehilangan fokus jendela melepas semua tombol', () => {
		const r = rig();
		r.key('keydown', 'ArrowUp');
		r.frames(10);
		r.on.blur({});
		expect(r.keycam.busy()).toBe(false);
		expect(r.running()).toBe(false);
	});

	it('penunjuk menahan kamera; tombol yang masih ditahan melanjutkan sesudahnya', () => {
		const r = rig();
		r.key('keydown', 'ArrowRight');
		r.frames(10);
		r.keycam.pause(true);
		const at = r.cam.lng;
		r.frames(20);
		expect(r.cam.lng).toBe(at);
		r.keycam.pause(false);
		r.frames(20);
		expect(r.cam.lng).toBeGreaterThan(at);
	});

	it('gerak program membuang sisa kecepatan dan ketukan singkat', () => {
		const r = rig();
		r.key('keydown', 'ArrowRight');
		r.frames(2);
		r.key('keyup', 'ArrowRight');
		r.keycam.cancelMomentum();
		const at = r.cam.lng;
		r.frames(20);
		expect(r.cam.lng).toBe(at);
		expect(r.running()).toBe(false);
	});

	it('Alt yang dipakai bersama panah tidak membuka menu peramban', () => {
		const onFine = vi.fn();
		const r = rig({ onFine });
		r.key('keydown', 'Alt', 'AltLeft', true);
		r.key('keydown', 'ArrowLeft', 'ArrowLeft', true);
		r.key('keyup', 'ArrowLeft', 'ArrowLeft', true);
		expect(r.key('keyup', 'Alt', 'AltLeft').preventDefault).toHaveBeenCalled();
		expect(onFine.mock.calls).toEqual([[true], [false]]);
		r.key('keydown', 'Alt', 'AltLeft', true);
		expect(r.key('keyup', 'Alt', 'AltLeft').preventDefault).not.toHaveBeenCalled();
	});
});

describe('kamera: pengubah ditekan di tengah gerak', () => {
	it('Alt yang ditekan sesudah panah melambatkan dan tidak membuka menu peramban', () => {
		const r = rig();
		r.key('keydown', 'ArrowRight');
		r.frames(30);
		expect(r.key('keydown', 'Alt', 'AltLeft', true).preventDefault).toHaveBeenCalled();
		const from = r.cam.lng;
		r.frames(60);
		expect(r.cam.lng - from).toBeLessThan(CAM.pan / 100 / 2);
		expect(r.key('keyup', 'Alt', 'AltLeft').preventDefault).toHaveBeenCalled();
		expect(r.keycam.busy()).toBe(true);
	});

	it('begitu juga selama tombol zoom di layar ditahan', () => {
		const r = rig();
		r.keycam.hold('zoomIn', true);
		r.key('keydown', 'Alt', 'AltLeft', true);
		expect(r.key('keyup', 'Alt', 'AltLeft').preventDefault).toHaveBeenCalled();
	});

	it('Cmd melepas panah yang keyup-nya tidak pernah datang; pengulangan tombol memulainya lagi', () => {
		const r = rig();
		r.key('keydown', 'ArrowRight');
		r.frames(30);
		r.key('keydown', 'Meta', 'MetaLeft', false, true);
		expect(r.keycam.busy()).toBe(false);
		r.key('keyup', 'Meta', 'MetaLeft');
		r.frames(300);
		expect(r.running()).toBe(false);
		r.key('keydown', 'ArrowRight');
		expect(r.keycam.busy()).toBe(true);
	});
});

describe('kamera: kepemilikan tombol', () => {
	afterEach(() => {
		setMapKeysActive(false);
		noteInteraction(null);
	});
	it('mengikuti perutean papan ketik', () => {
		const k = { key: 'ArrowUp', alt: false, ctrl: false, meta: false, shift: false };
		expect(mapOwnsKey(k, null, 'up')).toBe(false);
		setMapKeysActive(true);
		expect(mapOwnsKey(k, null, 'up')).toBe(true);
		noteInteraction('panel');
		expect(mapOwnsKey(k, null, 'up')).toBe(false);
		expect(mapOwnsKey({ ...k, alt: true }, null, 'up')).toBe(true);
		expect(mapOwnsKey({ ...k, key: '_', shift: true }, null, 'zoomOut')).toBe(true);
		expect(mapOwnsKey({ ...k, key: '+', ctrl: true }, null, 'zoomIn')).toBe(false);
	});
});
