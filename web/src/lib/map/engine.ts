/**
 * Semua yang menyentuh MapLibre ada di modul ini, dan modul ini hanya dimuat lewat
 * import() dinamis: cat pertama halaman tidak menunggu pustaka peta.
 */
import { AttributionControl, Map as MlMap, Marker, setWorkerUrl, type GeoJSONSource, type LngLatBoundsLike } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Alert, Bbox } from '../api/types';
import { DUR, ease, motionMs } from '../motion';
import { hatchPixels, parseHex, type CoverageCollection } from './coverage';
import { clampZoom, createKeyCamera, type CamAction } from './keycam';
import { needsReveal, sameItems, separationZoom, type ScreenPoint, type ScreenRect } from './view';

setWorkerUrl(new URL(workerUrl, location.href).href);

export const STYLE_LIGHT = 'https://tiles.openfreemap.org/styles/positron';
export const STYLE_DARK = 'https://tiles.openfreemap.org/styles/dark';

export type MapFailure = 'style' | 'tiles' | 'context' | 'init';

/** Warna lapisan peta, dibaca dari token CSS. */
export interface MapTheme {
	alert: string;
	/** garis dan arsir jangkauan observasi: netral, tidak terbaca sebagai baik atau buruk */
	coverage: string;
	/** garis dari tempat yang diklik ke lokasi terpilih */
	link: string;
}

export interface LonLat {
	lon: number;
	lat: number;
}

export interface EngineOptions {
	container: HTMLElement;
	bbox: Bbox;
	dark: boolean;
	/** paksa URL gaya (dipakai simulasi galat) */
	styleUrl?: string;
	reducedMotion: boolean;
	theme: MapTheme;
	onReady: () => void;
	onFail: (why: MapFailure, detail: string) => void;
	/**
	 * Klik di peta (bukan di titik lokasi). `alertIds` = peringatan dini yang poligonnya
	 * memuat koordinat itu; klik tidak pernah "ditelan" poligon.
	 */
	onTap: (lon: number, lat: number, alertIds: string[]) => void;
	/** Zoom berubah; paling banyak sekali per bingkai. Geser murni tidak mengubah jarak antartitik. */
	onZoom: () => void;
	/** Penunjuk diam di atas peta (bukan di atas titik atau kontrol); null = sudah pergi atau peta bergerak. */
	onHover: (at: (LonLat & { x: number; y: number }) | null) => void;
	/** Mode halus kamera menyala atau padam. */
	onFine: (fine: boolean) => void;
}

export interface Engine {
	addMarker(el: HTMLElement, lon: number, lat: number): { remove(): void; move(lon: number, lat: number): void };
	/** Letak sebuah koordinat di layar, piksel relatif terhadap wadah peta. */
	project(lon: number, lat: number): ScreenPoint;
	/** Penanda kecil di koordinat yang diklik, dengan garis dan jarak ke lokasi terpilih; null menghapusnya. */
	setPin(at: LonLat | null, link?: LonLat & { text: string }): void;
	setAlerts(alerts: Alert[]): void;
	setCoverage(data: CoverageCollection, visible: boolean): void;
	setDark(dark: boolean, theme: MapTheme): void;
	/** Menahan atau melepas satu gerak kamera dari tombol di layar. */
	hold(action: CamAction, on: boolean, fine?: boolean): void;
	/** Satu langkah perbesaran yang dihaluskan; `fine` = seperempat langkah. */
	zoomStep(dir: 1 | -1, fine?: boolean): void;
	/**
	 * Membawa sebuah lokasi ke dalam pandangan. Tidak melakukan apa-apa bila sudah terlihat jelas;
	 * zoom hanya bertambah bila lokasi itu bertumpuk dengan `neighbours`.
	 */
	reveal(at: LonLat, neighbours: readonly LonLat[], obstacles: readonly ScreenRect[]): void;
	/** Kembali ke bingkai awal yang memuat semua lokasi, utara di atas. */
	resetView(): void;
	setReducedMotion(reduced: boolean): void;
	setBbox(bbox: Bbox): void;
	destroy(): void;
}

/**
 * Ruang untuk lingkaran dan nama titik di tepi peta; dipersempit pada wadah kecil. Di layar lebar
 * bagian bawah disisakan untuk legenda, supaya titik paling barat tidak tertutup.
 */
function fitPadding(el: HTMLElement): { top: number; right: number; bottom: number; left: number } {
	const side = Math.round(Math.min(72, el.clientWidth * 0.12));
	const top = Math.round(Math.min(64, el.clientHeight * 0.14));
	const legend = matchMedia('(max-width: 760px)').matches ? 0 : Math.round(Math.min(230, el.clientHeight * 0.36));
	return { top, right: side, bottom: Math.max(Math.round(top * 0.9), legend), left: side };
}
const STYLE_TIMEOUT_MS = 20_000;
const TILE_WATCH_MS = 15_000;
const TILE_ERROR_LIMIT = 6;
/** Penunjuk harus diam selama ini sebelum keterangan tempat muncul. */
const HOVER_REST_MS = 280;
/** Roda tetikus menahan kamera papan ketik selama ini. */
const WHEEL_PAUSE_MS = 250;
/** Label jarak pada garis disembunyikan bila garisnya lebih pendek dari ini (piksel). */
const LINK_LABEL_MIN_PX = 120;

const SRC = { coverage: 'clout-coverage', alerts: 'clout-alerts', link: 'clout-link' } as const;
const OWN_SOURCES = new Set<string>(Object.values(SRC));
const ALERT_FILL = 'clout-alerts-fill';
const COVERAGE_LAYERS = ['clout-coverage-none', 'clout-coverage-observed', 'clout-coverage-observed-line', 'clout-coverage-derived-line'];
/** Salinan warna laut di atas arsir: di laut arsirnya tinggal samar, di darat tetap terbaca. */
const SEA_VEIL = 'clout-sea-veil';
const SEA_VEIL_OPACITY = 0.72;
/** Arsir sebelum darat dan laut tergambar; tanpa peta dasar arsir penuh hanya menutupi layar. */
const HATCH_CALM = 0.2;
const HATCH_NONE = 'clout-hatch-none';
const HATCH_ALERT = 'clout-hatch-alert';

/** Gaya gelap bawaan hampir tidak membedakan darat dan laut; kedua lapisan ini diberi jarak terang yang cukup. */
const DARK_BASE: Array<[layer: string, prop: 'background-color' | 'fill-color', color: string]> = [
	['background', 'background-color', '#27313a'],
	['water', 'fill-color', '#10171d']
];
/** Nama tempat pada gaya gelap terlalu redup untuk dibaca; namanya tetap lebih tenang daripada titik lokasi. */
const DARK_PLACE_TEXT = '#a3adb5';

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

type GeoData = Parameters<GeoJSONSource['setData']>[0];

function linkGeoJson(from: LonLat | null, to: LonLat | null): GeoData {
	const coordinates = from && to ? [[from.lon, from.lat], [to.lon, to.lat]] : [];
	return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } } as GeoData;
}

function alertsGeoJson(alerts: Alert[]): GeoData {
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
	return fc as GeoData;
}

export function createEngine(o: EngineOptions): Engine {
	let dead = false;
	let ready = false;
	let tileOk = false;
	/** darat dan laut sudah tergambar pada gaya yang sekarang */
	let baseShown = false;
	let tileErrors = 0;
	let alerts: Alert[] = [];
	let coverage: CoverageCollection | null = null;
	let coverageOn = false;
	let link: { from: LonLat; to: LonLat } | null = null;
	let theme = o.theme;
	let dark = o.dark;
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
		maxPitch: 0,
		// papan ketik ditangani kamera sendiri; penangan bawaan juga memutar dan memiringkan peta lewat Shift+panah
		keyboard: false,
		locale: { 'Map.Title': 'Peta prakiraan', 'AttributionControl.ToggleAttribution': 'Tampilkan sumber peta' },
		touchPitch: false,
		fadeDuration: o.reducedMotion ? 0 : 200
	});
	map.touchZoomRotate?.disableRotation?.();
	map.addControl(new AttributionControl({ compact: true }), 'bottom-right');
	// gaya gelap merujuk ikon titik kota yang tidak ada di berkas ikonnya; namanya cukup tanpa titik
	map.setMissingStyleImageResolver((id) => {
		if (!id.startsWith('clout-') && !map.hasImage(id)) map.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
	});

	const fail = (why: MapFailure, detail: string) => {
		if (dead) return;
		o.onFail(why, detail);
	};

	const styleTimer = setTimeout(() => {
		if (!ready) fail('style', 'gaya peta tidak termuat dalam batas waktu');
	}, STYLE_TIMEOUT_MS);
	let tileTimer: ReturnType<typeof setTimeout> | null = null;

	/** Lapisan kita ditaruh tepat di bawah deretan label di puncak gaya, supaya nama tempat tetap terbaca. */
	function belowLabels(): string | undefined {
		let id: string | undefined;
		for (const l of [...map.getStyle().layers].reverse()) {
			if (l.id.startsWith('clout-')) continue;
			if (l.type !== 'symbol') break;
			id = l.id;
		}
		return id;
	}

	function addHatch(id: string, color: string, size: number, lineWidth: number, alpha: number, dir: '/' | '\\'): void {
		if (map.hasImage(id)) return;
		const data = hatchPixels(size, lineWidth, parseHex(color) ?? [110, 120, 130], alpha, dir);
		map.addImage(id, { width: size, height: size, data }, { pixelRatio: 2 });
	}

	/** Memasang sumber, pola, dan lapisan yang belum ada. Dipanggil lagi setiap kali gaya diganti. */
	function ensureLayers(): void {
		if (dead) return;
		try {
			if (dark && !userStyle) {
				for (const [id, prop, color] of DARK_BASE) if (map.getLayer(id)) map.setPaintProperty(id, prop, color);
				for (const l of map.getStyle().layers) if (l.type === 'symbol' && l.id.startsWith('place_')) map.setPaintProperty(l.id, 'text-color', DARK_PLACE_TEXT);
			}
			addHatch(HATCH_NONE, theme.coverage, 20, 1.6, 0.34, '/');
			addHatch(HATCH_ALERT, theme.alert, 14, 2.6, 0.8, '\\');

			const source = (id: string, data: GeoData) => {
				if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data });
			};
			source(SRC.coverage, (coverage ?? { type: 'FeatureCollection', features: [] }) as GeoData);
			source(SRC.alerts, alertsGeoJson(alerts));
			source(SRC.link, linkGeoJson(link?.from ?? null, link?.to ?? null));

			const before = belowLabels();
			const layer = (l: Parameters<typeof map.addLayer>[0]) => {
				if (!map.getLayer(l.id)) map.addLayer(l, before);
			};
			const visibility = coverageOn ? 'visible' : 'none';
			const kind = (k: string) => ['==', ['get', 'kind'], k] as ['==', ['get', string], string];
			layer({ id: COVERAGE_LAYERS[0], type: 'fill', source: SRC.coverage, filter: kind('none'), layout: { visibility }, paint: { 'fill-pattern': HATCH_NONE, 'fill-opacity': baseShown ? 1 : HATCH_CALM } });
			const water = map.getStyle().layers.find((l) => l.id === 'water');
			if (water?.type === 'fill' && water['source-layer']) {
				layer({
					id: SEA_VEIL,
					type: 'fill',
					source: water.source,
					'source-layer': water['source-layer'],
					...(water.filter ? { filter: water.filter } : {}),
					layout: { visibility },
					paint: { 'fill-color': water.paint?.['fill-color'] ?? '#c2c8ca', 'fill-opacity': SEA_VEIL_OPACITY }
				});
			}
			layer({
				id: COVERAGE_LAYERS[1],
				type: 'fill',
				source: SRC.coverage,
				filter: kind('observed'),
				layout: { visibility },
				paint: { 'fill-color': theme.coverage, 'fill-opacity': 0.14 }
			});
			layer({
				id: COVERAGE_LAYERS[2],
				type: 'line',
				source: SRC.coverage,
				filter: kind('observed'),
				layout: { visibility },
				paint: { 'line-color': theme.coverage, 'line-width': 1.75 }
			});
			layer({
				id: COVERAGE_LAYERS[3],
				type: 'line',
				source: SRC.coverage,
				filter: kind('derived-edge'),
				layout: { visibility },
				paint: { 'line-color': theme.coverage, 'line-width': 1.25, 'line-dasharray': [4, 3] }
			});
			layer({ id: ALERT_FILL, type: 'fill', source: SRC.alerts, paint: { 'fill-color': theme.alert, 'fill-opacity': 0.1 } });
			layer({ id: 'clout-alerts-hatch', type: 'fill', source: SRC.alerts, paint: { 'fill-pattern': HATCH_ALERT, 'fill-opacity': 0.75 } });
			// batas tiap kecamatan baru berguna setelah peta diperbesar; pada zoom wilayah hanya menjadi jaring garis
			layer({ id: 'clout-alerts-line', type: 'line', source: SRC.alerts, minzoom: 9, paint: { 'line-color': theme.alert, 'line-width': 1.25 } });
			layer({ id: 'clout-link-line', type: 'line', source: SRC.link, paint: { 'line-color': theme.link, 'line-width': 2, 'line-dasharray': [2, 1.5] } });
		} catch (e) {
			console.warn('[peta] lapisan tambahan gagal dipasang', e);
		}
	}

	/** Mengganti isi sumber; bila sumbernya belum ada (gaya sedang diganti) pemasangan berikutnya memakai isi terbaru. */
	function setSource(id: string, data: GeoData): void {
		if (!ready || dead) return;
		(map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
	}

	// Siap = gaya sudah terpasang. Ubin boleh menyusul: jaringan lambat bukan kegagalan peta.
	// 'style.load' juga datang lagi setelah setStyle (ganti tema), yang membuang lapisan kita.
	const onStyle = () => {
		ensureLayers();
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
		if (ev.dataType !== 'source' || OWN_SOURCES.has(ev.sourceId ?? '')) return;
		if (ev.tile) tileOk = true;
		if (baseShown || !ready || dead || !tileOk || !ev.sourceId || !map.isSourceLoaded(ev.sourceId)) return;
		baseShown = true;
		if (map.getLayer(COVERAGE_LAYERS[0])) map.setPaintProperty(COVERAGE_LAYERS[0], 'fill-opacity', 1);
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
		clearHover();
		// titik lokasi adalah tombol sendiri; klik padanya tidak dihitung sebagai klik peta
		const target = e.originalEvent?.target;
		if (target instanceof Element && target.closest('.maplibregl-marker')) return;
		const ids = new Set<string>();
		try {
			if (map.getLayer(ALERT_FILL)) {
				for (const f of map.queryRenderedFeatures(e.point, { layers: [ALERT_FILL] })) {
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

	/* ---------- kamera ---------- */

	const markers = new Set<Marker>();
	const keycam = createKeyCamera({
		target: {
			getCenter: () => map.getCenter(),
			getZoom: () => map.getZoom(),
			getMinZoom: () => map.getMinZoom(),
			getMaxZoom: () => map.getMaxZoom(),
			project: (at) => map.project([at.lng, at.lat]),
			unproject: (at) => map.unproject(at),
			jumpTo: (center, zoom) => {
				touched = true;
				map.jumpTo({ center: [center.lng, center.lat], zoom });
			}
		},
		reduced: o.reducedMotion,
		onFine: o.onFine,
		onActive: (active) => {
			// posisi titik tidak dibulatkan ke piksel penuh selama kamera berjalan, supaya tidak bergetar terhadap peta
			for (const m of markers) {
				m.setSubpixelPositioning(active);
				if (!active) m.setOffset(m.getOffset()); // memicu pembulatan: tulisan kembali tajam saat diam
			}
		}
	});
	// penunjuk selalu menang atas papan ketik
	map.on('mousedown', () => keycam.cancelMomentum());
	map.on('dragstart', () => keycam.pause(true));
	map.on('dragend', () => keycam.pause(false));
	map.on('wheel', () => keycam.pauseFor(WHEEL_PAUSE_MS));

	/* ---------- keterangan tempat di bawah penunjuk ---------- */

	let hoverTimer: ReturnType<typeof setTimeout> | null = null;
	let hovering = false;
	function clearHover(): void {
		if (hoverTimer) clearTimeout(hoverTimer);
		hoverTimer = null;
		if (!hovering) return;
		hovering = false;
		o.onHover(null);
	}
	map.on('mousemove', (e) => {
		clearHover();
		if (e.originalEvent.target !== map.getCanvas() || e.originalEvent.buttons !== 0 || map.isMoving()) return;
		hoverTimer = setTimeout(() => {
			hoverTimer = null;
			if (dead) return;
			hovering = true;
			o.onHover({ lon: e.lngLat.lng, lat: e.lngLat.lat, x: e.point.x, y: e.point.y });
		}, HOVER_REST_MS);
	});
	map.on('mouseout', clearHover);
	map.on('movestart', clearHover);

	/* ---------- tempat yang diklik ---------- */

	let pin: Marker | null = null;
	let linkLabel: Marker | null = null;

	/** Label jarak hanya tampil bila garisnya cukup panjang untuk memuatnya di antara pin dan titik. */
	function placeLinkLabel(): void {
		if (!linkLabel || !link) return;
		const a = map.project([link.from.lon, link.from.lat]);
		const b = map.project([link.to.lon, link.to.lat]);
		linkLabel.getElement().style.visibility = Math.hypot(a.x - b.x, a.y - b.y) < LINK_LABEL_MIN_PX ? 'hidden' : '';
	}

	let zoomFrame = 0;
	map.on('zoom', () => {
		if (zoomFrame) return;
		zoomFrame = requestAnimationFrame(() => {
			zoomFrame = 0;
			if (dead) return;
			placeLinkLabel();
			o.onZoom();
		});
	});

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
			markers.add(m);
			return {
				remove: () => {
					markers.delete(m);
					m.remove();
				},
				move: (x, y) => void m.setLngLat([x, y])
			};
		},
		project(lon, lat) {
			const p = map.project([lon, lat]);
			return { x: p.x, y: p.y };
		},
		setPin(at, to) {
			if (dead) return;
			link = at && to ? { from: at, to } : null;
			setSource(SRC.link, linkGeoJson(link?.from ?? null, link?.to ?? null));
			if (!at) {
				if (pin) markers.delete(pin);
				pin?.remove();
				pin = null;
			} else if (!pin) {
				// peta menulis transform pada elemen terluar; bentuk dan animasinya ada di elemen dalam
				const el = document.createElement('div');
				el.className = 'clout-tap-pin';
				el.setAttribute('aria-hidden', 'true');
				el.append(document.createElement('span'));
				pin = new Marker({ element: el, anchor: 'center' }).setLngLat([at.lon, at.lat]).addTo(map);
				markers.add(pin);
			} else {
				pin.setLngLat([at.lon, at.lat]);
			}
			if (!at || !to) {
				if (linkLabel) markers.delete(linkLabel);
				linkLabel?.remove();
				linkLabel = null;
				return;
			}
			if (!linkLabel) {
				const el = document.createElement('div');
				el.className = 'clout-link-label';
				el.setAttribute('aria-hidden', 'true');
				linkLabel = new Marker({ element: el, anchor: 'center' }).setLngLat([at.lon, at.lat]).addTo(map);
				markers.add(linkLabel);
			}
			linkLabel.getElement().textContent = to.text;
			linkLabel.setLngLat([(at.lon + to.lon) / 2, (at.lat + to.lat) / 2]);
			placeLinkLabel();
		},
		setAlerts(next) {
			// daftar disaring ulang tiap beberapa detik; poligon yang sama tidak perlu dipotong menjadi ubin lagi
			if (sameItems(alerts, next)) return;
			alerts = next;
			setSource(SRC.alerts, alertsGeoJson(alerts));
		},
		setCoverage(next, visible) {
			const changed = next !== coverage;
			coverage = next;
			coverageOn = visible;
			if (!ready || dead) return;
			if (changed) setSource(SRC.coverage, next as GeoData);
			for (const id of [...COVERAGE_LAYERS, SEA_VEIL]) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
		},
		setDark(nextDark, nextTheme) {
			if (dead || userStyle) return;
			theme = nextTheme;
			dark = nextDark;
			baseShown = false;
			// tanpa diff: gaya dibangun ulang penuh sehingga 'style.load' datang dan lapisan kita dipasang lagi
			map.setStyle(dark ? STYLE_DARK : STYLE_LIGHT, { diff: false });
		},
		hold: (action, on, fine) => keycam.hold(action, on, fine),
		zoomStep(dir, fine = false) {
			if (dead) return;
			keycam.cancelMomentum();
			touched = true;
			const zoom = clampZoom(map.getZoom() + dir * (fine ? 0.25 : 1), map.getMinZoom(), map.getMaxZoom());
			map.easeTo({ zoom, duration: motionMs(DUR.slow), easing: ease.power2Out });
		},
		reveal(at, neighbours, obstacles) {
			if (dead || keycam.busy()) return;
			const p = map.project([at.lon, at.lat]);
			const gap = neighbours.reduce((min, n) => {
				const q = map.project([n.lon, n.lat]);
				return Math.min(min, Math.hypot(q.x - p.x, q.y - p.y));
			}, Infinity);
			const now = map.getZoom();
			const zoom = separationZoom(now, gap, map.getMaxZoom());
			const hidden = needsReveal(p, { width: o.container.clientWidth, height: o.container.clientHeight }, obstacles);
			if (!hidden && zoom === now) return;
			keycam.cancelMomentum();
			touched = true;
			const lngLat: [number, number] = [at.lon, at.lat];
			// sudah terlihat tetapi bertumpuk: perbesar di tempat, titiknya tidak bergeser
			map.easeTo({ ...(hidden ? { center: lngLat } : { around: lngLat }), zoom, duration: ready ? motionMs(DUR.map) : 0, easing: ease.power2InOut });
		},
		resetView() {
			if (dead || keycam.busy()) return;
			keycam.cancelMomentum();
			touched = false;
			try {
				map.fitBounds(padded(framed, 0), {
					padding: fitPadding(o.container),
					linear: true,
					bearing: 0,
					pitch: 0,
					duration: motionMs(DUR.map),
					easing: ease.power2InOut
				});
			} catch {
				/* wadah terlalu kecil untuk dibingkai: biarkan tampilan lama */
			}
		},
		setReducedMotion: (reduced) => keycam.setReducedMotion(reduced),
		setBbox(bbox) {
			if (dead) return;
			framed = bbox;
			try {
				map.setMaxBounds(limits(bbox));
				// pandangan yang sudah digeser pengguna tidak dibingkai ulang; bingkai baru berlaku untuk "Tampilan awal"
				if (!touched) map.fitBounds(padded(bbox, 0), { padding: fitPadding(o.container), animate: false });
			} catch {
				/* bbox aneh: biarkan tampilan lama */
			}
		},
		destroy() {
			dead = true;
			keycam.destroy();
			if (hoverTimer) clearTimeout(hoverTimer);
			if (zoomFrame) cancelAnimationFrame(zoomFrame);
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
