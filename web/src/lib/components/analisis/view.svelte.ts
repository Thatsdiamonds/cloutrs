/** Keadaan bersama halaman Analisis: kursor waktu semua grafik, jarak prakiraan terpilih, dan bentuk CSV. */
import type { Lead } from '../../api/types';
import type { CsvStyle } from '../../util/csv';

export const view = $state<{ hoverT: number | null; lead: Lead; csv: CsvStyle }>({ hoverT: null, lead: 'd1', csv: 'titik' });
