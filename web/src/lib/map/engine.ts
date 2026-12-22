/**
 * Semua yang menyentuh MapLibre ada di modul ini, dan modul ini hanya dimuat lewat
 * import() dinamis: cat pertama halaman tidak menunggu pustaka peta.
 */
import { AttributionControl, Map as MlMap, Marker, NavigationControl, setWorkerUrl, type GeoJSONSource, type LngLatBoundsLike } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Alert, Bbox } from '../api/types';

setWorkerUrl(new URL(workerUrl, location.href).href);

export const STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/positron';
export const STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';

export type MapFailure = 'style' | 'tiles' | 'context' | 'init';

export interface EngineOptions {
	container: HTMLElement;
	bbox: Bbox;
	dark: boolean;
	/** paksa URL gaya (dipakai simulasi galat) */
	styleUrl?: string;
	reducedMotion: boolean;
	alertColor: string;
	onReady: () => void;
	onFail: (why: MapFailure, detail: string) => void;
	/**
	 * Ketukan di peta (bukan di titik lokasi). `alertIds` = peringatan dini yang poligonnya
	 * memuat koordinat itu; ketukan tidak pernah "ditelan" poligon.
	 */
	onTap: (lon: number, lat: number, alertIds: string[]) => void;
	/** Peta bergeser atau berubah zoom; paling banyak sekali per frame. */
	onMove: () => void;
}

export interface Engine {
	addMarker(el: HTMLElement, lon: number, lat: number): { remove(): void; move(lon: number, lat: number): void };
	/** Penanda kecil di koordinat yang diketuk; null menghapusnya. */
	setPin(at: { lon: number; lat: number } | null): void;
	setAlerts(alerts: Alert[]): void;
	setDark(dark: boolean, alertColor: string): void;
	setBbox(bbox: Bbox): void;
	destroy(): void;
}

/** Ruang untuk lingkaran dan nama titik di tepi peta; dipersempit pada wadah kecil. */
function fitPadding(el: HTMLElement): { top: number; right: number; bottom: number; left: number } {
	const side = Math.round(Math.min(72, el.clientWidth * 0.12));
	const top = Math.round(Math.min(64, el.clientHeight * 0.14));
	return { top, right: side, bottom: Math.round(top * 0.9), left: side };
}
const STYLE_TIMEOUT_MS = 20_000;
const TILE_WATCH_MS = 15_000;
const TILE_ERROR_LIMIT = 6;

/**
 * Batas geser peta: wilayah data ditambah satu kali rentangnya di tiap sisi. Batas yang lebih sempit
 * memaksa zoom minimum naik pada wadah yang tinggi (ponsel tegak), sehingga titik di tepi terpotong.
 */
function limits(b: Bbox): LngLatBoundsLike {
	const pad = Math.max(b[2] - b[0], b[3] - b[1], 1);
	return [
		[Math.max(-180, b[0] - pad), Math.max(-85, b[1] - pad)],
		[Math.min(180, b[2] + pad), Math.min(85, b[3] + pad)]
	];
}

function padded(b: Bbox, pad: number): LngLatBoundsLike {
	return [
		[b[0] - pad, b[1] - pad],
		[b[2] + pad, b[3] + pad]
	];
}

type AlertCollection = Parameters<GeoJSONSource['setData']>[0];

function alertsGeoJson(alerts: Alert[]): AlertCollection {
	const fc = {
		type: 'FeatureCollection' as const,
		features: alerts
			.filter((a) => a.polygons.length > 0)
			.map((a) => ({
				type: 'Feature' as const,
				properties: { id: a.id },
				geometry: { type: 'MultiPolygon' as const, coordinates: a.polygons.map((ring) => [ring]) }
			}))
	};
	return fc as AlertCollection;
}

export function createEngine(o: EngineOptions): Engine {
	let dead = false;
	let ready = false;
	let tileOk = false;
	let tileErrors = 0;
	let alerts: Alert[] = [];
	let alertColor = o.alertColor;
	const userStyle = o.styleUrl ?? null;

	const map = new MlMap({
		container: o.container,
		style: userStyle ?? (o.dark ? STYLE_DARK : STYLE_LIGHT),
		bounds: padded(o.bbox, 0),
		fitBoundsOptions: { padding: fitPadding(o.container), animate: false },
		maxBounds: limits(o.bbox),
		minZoom: 4,
		maxZoom: 13,
		attributionControl: false,
		dragRotate: false,
		pitchWithRotate: false,
		touchPitch: false,
		fadeDuration: o.reducedMotion ? 0 : 200
	});
	map.touchZoomRotate?.disableRotation?.();
	map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
	map.addControl(new NavigationControl({ showCompass: false }), 'top-right');

	const fail = (why: MapFailure, detail: string) => {
		if (dead) return;
		o.onFail(why, detail);
	};

	const styleTimer = setTimeout(() => {
		if (!ready) fail('style', 'gaya peta tidak termuat dalam batas waktu');
	}, STYLE_TIMEOUT_MS);
	let tileTimer: ReturnType<typeof setTimeout> | null = null;

	function ensureAlertLayers(): void {
		if (dead) return;
		try {
			if (!map.getSource('clout-alerts')) {
				map.addSource('clout-alerts', { type: 'geojson', data: alertsGeoJson(alerts) });
			}
			if (!map.getLayer('clout-alerts-fill')) {
				map.addLayer({ id: 'clout-alerts-fill', type: 'fill', source: 'clout-alerts', paint: { 'fill-color': alertColor, 'fill-opacity': 0.16 } });
			}
			if (!map.getLayer('clout-alerts-line')) {
				map.addLayer({ id: 'clout-alerts-line', type: 'line', source: 'clout-alerts', paint: { 'line-color': alertColor, 'line-width': 1.5 } });
			}
		} catch (e) {
			console.warn('[peta] lapisan peringatan gagal dipasang', e);
		}
	}

	// Siap = gaya sudah terpasang. Ubin boleh menyusul: jaringan lambat bukan kegagalan peta.
	// 'style.load' juga datang lagi setelah setStyle (ganti tema), yang membuang lapisan kita.
	const onStyle = () => {
		ensureAlertLayers();
		if (ready) return;
		ready = true;
		clearTimeout(styleTimer);
		o.onReady();
		tileTimer = setTimeout(() => {
			tileTimer = null;
		}, TILE_WATCH_MS);
	};
	map.on('style.load', onStyle);
	map.on('load', onStyle);
	map.on('data', (e) => {
		const ev = e as { dataType?: string; tile?: unknown; sourceId?: string };
		if (ev.dataType === 'source' && ev.tile && ev.sourceId !== 'clout-alerts') tileOk = true;
	});
	map.on('error', (e) => {
		const err = (e as { error?: { message?: string; status?: number } }).error;
		const detail = err?.message ?? 'galat peta';
		if (!ready) {
			// sebelum 'load': gaya / sprite / glyph tidak bisa diambil
			clearTimeout(styleTimer);
			fail('style', detail);
			return;
		}
		tileErrors++;
		if (!tileOk && tileTimer !== null && tileErrors >= TILE_ERROR_LIMIT) fail('tiles', detail);
	});
	map.on('click', (e) => {
		// titik lokasi adalah tombol sendiri; ketukan padanya tidak dihitung sebagai ketukan peta
		const target = e.originalEvent?.target;
		if (target instanceof Element && target.closest('.maplibregl-marker')) return;
		const ids = new Set<string>();
		try {
			if (map.getLayer('clout-alerts-fill')) {
				for (const f of map.queryRenderedFeatures(e.point, { layers: ['clout-alerts-fill'] })) {
					const id = f.properties?.id;
					if (typeof id === 'string') ids.add(id);
				}
			}
		} catch {
			/* gaya sedang diganti: anggap tidak ada poligon di titik itu */
		}
		o.onTap(e.lngLat.lng, e.lngLat.lat, [...ids]);
	});

	// Selama pengguna belum menggeser atau memperbesar peta, perubahan ukuran wadah (panel samping
	// muncul, layar diputar) membingkai ulang semua titik supaya tidak ada yang terpotong di tepi.
	let framed = o.bbox;
	let touched = false;
	map.on('movestart', (e) => {
		if ((e as { originalEvent?: unknown }).originalEvent) touched = true;
	});
	map.on('resize', () => {
		if (touched || dead) return;
		try {
			map.fitBounds(padded(framed, 0), { padding: fitPadding(o.container), animate: false });
		} catch {
			/* wadah terlalu kecil untuk dibingkai: biarkan tampilan lama */
		}
	});

	let moveFrame = 0;
	map.on('move', () => {
		if (moveFrame) return;
		moveFrame = requestAnimationFrame(() => {
			moveFrame = 0;
			if (!dead) o.onMove();
		});
	});

	let pin: Marker | null = null;

	const canvas = map.getCanvas();
	let lostTimer: ReturnType<typeof setTimeout> | null = null;
	const onLost = () => {
		lostTimer = setTimeout(() => fail('context', 'konteks WebGL hilang'), 5000);
	};
	const onRestored = () => {
		if (lostTimer) clearTimeout(lostTimer);
		lostTimer = null;
	};
	canvas.addEventListener('webglcontextlost', onLost);
	canvas.addEventListener('webglcontextrestored', onRestored);

	return {
		addMarker(el, lon, lat) {
			const m = new Marker({ element: el, anchor: 'center' }).setLngLat([lon, lat]).addTo(map);
			return {
				remove: () => m.remove(),
				move: (x, y) => void m.setLngLat([x, y])
			};
		},
		setPin(at) {
			if (!at) {
				pin?.remove();
				pin = null;
				return;
			}
			if (!pin) {
				const el = document.createElement('div');
				el.className = 'clout-tap-pin';
				el.setAttribute('aria-hidden', 'true');
				pin = new Marker({ element: el, anchor: 'center' });
				pin.setLngLat([at.lon, at.lat]).addTo(map);
			} else {
				pin.setLngLat([at.lon, at.lat]);
			}
		},
		setAlerts(next) {
			alerts = next;
			if (!ready || dead) return;
			const src = map.getSource('clout-alerts') as GeoJSONSource | undefined;
			if (src) src.setData(alertsGeoJson(alerts));
			else ensureAlertLayers();
		},
		setDark(dark, color) {
			alertColor = color;
			if (dead || userStyle) return;
			map.setStyle(dark ? STYLE_DARK : STYLE_LIGHT);
		},
		setBbox(bbox) {
			if (dead) return;
			framed = bbox;
			try {
				map.setMaxBounds(limits(bbox));
				map.fitBounds(padded(bbox, 0), { padding: fitPadding(o.container), animate: false });
			} catch {
				/* bbox aneh: biarkan tampilan lama */
			}
		},
		destroy() {
			dead = true;
			if (moveFrame) cancelAnimationFrame(moveFrame);
			clearTimeout(styleTimer);
			if (tileTimer) clearTimeout(tileTimer);
			if (lostTimer) clearTimeout(lostTimer);
			canvas.removeEventListener('webglcontextlost', onLost);
			canvas.removeEventListener('webglcontextrestored', onRestored);
			try {
				map.remove();
			} catch {
				/* abaikan */
			}
		}
	};
}
