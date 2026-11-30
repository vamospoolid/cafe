export const CANVAS_WIDTH = 1200;
export const CANVAS_HEIGHT = 720;
export const TABLE_CARD_SIZE = 124;
export const TABLE_MIN_GAP = 16;
export const SNAP_GRID_PX = 12;

export interface TablePosition {
  id: number;
  posX: number; // 0..100 percentage of CANVAS_WIDTH
  posY: number; // 0..100 percentage of CANVAS_HEIGHT
}

export interface AlignmentGuide {
  axis: 'x' | 'y';
  px: number;
}

const STANDARD_ZONES = ['Indoor', 'VIP', 'Outdoor', 'Bar', 'Area Umum'] as const;

/**
 * Mengelompokkan nama area meja mentah menjadi Zona Ruangan yang rapi.
 */
export function resolveTableZone(table: { name?: string | null; tableNo?: string | null }): string {
  const raw = String(table?.name || '').trim();
  if (!raw) return 'Area Umum';
  const lower = raw.toLowerCase();

  if (lower.includes('vip') || lower.includes('booth') || lower.includes('private') || lower.includes('vvip')) {
    return 'VIP';
  }
  if (lower.includes('outdoor') || lower.includes('garden') || lower.includes('teras') || lower.includes('rooftop') || lower.includes('smoking') || lower.includes('taman')) {
    return 'Outdoor';
  }
  if (lower.includes('bar') || lower.includes('counter')) {
    return 'Bar';
  }
  if (
    lower.includes('indoor') ||
    lower.includes('kaca') ||
    lower.includes('tengah') ||
    lower.includes('family') ||
    lower.includes('keluarga') ||
    lower.includes('lantai') ||
    lower.includes('utama')
  ) {
    return 'Indoor';
  }

  // Jika nama custom pendek (mis. "Mezzanine"), pertahankan sebagai zona; bila ada akhiran angka meja, kelompokkan ke 'Indoor'
  if (/\d+$/.test(raw) || raw.length > 20) {
    return 'Indoor';
  }
  return raw;
}

export function getSortedZoneList(tables: any[]): string[] {
  const present = new Set<string>(tables.map((t) => resolveTableZone(t)));
  const ordered: string[] = [];
  for (const z of STANDARD_ZONES) {
    if (present.has(z)) ordered.push(z);
  }
  for (const z of present) {
    if (!ordered.includes(z)) ordered.push(z);
  }
  return ['Semua', ...ordered];
}

export function pctToPxX(pct: number): number {
  return (pct / 100) * CANVAS_WIDTH;
}

export function pctToPxY(pct: number): number {
  return (pct / 100) * CANVAS_HEIGHT;
}

export function pxToPctX(px: number): number {
  const maxPx = CANVAS_WIDTH - TABLE_CARD_SIZE - 12;
  const clamped = Math.max(12, Math.min(maxPx, px));
  return Number(((clamped / CANVAS_WIDTH) * 100).toFixed(2));
}

export function pxToPctY(px: number): number {
  const maxPx = CANVAS_HEIGHT - TABLE_CARD_SIZE - 12;
  const clamped = Math.max(12, Math.min(maxPx, px));
  return Number(((clamped / CANVAS_HEIGHT) * 100).toFixed(2));
}

export function isBoxesOverlapping(ax: number, ay: number, bx: number, by: number, gap = TABLE_MIN_GAP): boolean {
  const span = TABLE_CARD_SIZE + gap;
  return Math.abs(ax - bx) < span && Math.abs(ay - by) < span;
}

export function findOverlappingTableIds(positions: TablePosition[]): Set<number> {
  const overlapping = new Set<number>();
  for (let i = 0; i < positions.length; i++) {
    const a = positions[i];
    const ax = pctToPxX(a.posX);
    const ay = pctToPxY(a.posY);
    for (let j = i + 1; j < positions.length; j++) {
      const b = positions[j];
      const bx = pctToPxX(b.posX);
      const by = pctToPxY(b.posY);
      if (isBoxesOverlapping(ax, ay, bx, by, 4)) {
        overlapping.add(a.id);
        overlapping.add(b.id);
      }
    }
  }
  return overlapping;
}

/**
 * Mencari slot posisi kosong terdekat pada kanvas tetap agar meja tidak menumpuk.
 */
export function findNearestFreePositionPx(
  targetX: number,
  targetY: number,
  others: Array<{ x: number; y: number }>
): { x: number; y: number } {
  const maxX = CANVAS_WIDTH - TABLE_CARD_SIZE - 16;
  const maxY = CANVAS_HEIGHT - TABLE_CARD_SIZE - 16;
  const clampedX = Math.max(16, Math.min(maxX, targetX));
  const clampedY = Math.max(16, Math.min(maxY, targetY));

  const collides = (cx: number, cy: number) =>
    others.some((o) => isBoxesOverlapping(cx, cy, o.x, o.y, TABLE_MIN_GAP));

  if (!collides(clampedX, clampedY)) {
    return { x: clampedX, y: clampedY };
  }

  // Pencarian spiral bertahap dari posisi target
  const step = 24;
  for (let radius = step; radius <= 720; radius += step) {
    for (let angleDeg = 0; angleDeg < 360; angleDeg += 30) {
      const rad = (angleDeg * Math.PI) / 180;
      const candX = Math.round((clampedX + Math.cos(rad) * radius) / SNAP_GRID_PX) * SNAP_GRID_PX;
      const candY = Math.round((clampedY + Math.sin(rad) * radius) / SNAP_GRID_PX) * SNAP_GRID_PX;
      if (candX >= 16 && candX <= maxX && candY >= 16 && candY <= maxY && !collides(candX, candY)) {
        return { x: candX, y: candY };
      }
    }
  }

  // Fallback scan grid menyeluruh
  for (let y = 24; y <= maxY; y += TABLE_CARD_SIZE + TABLE_MIN_GAP) {
    for (let x = 24; x <= maxX; x += TABLE_CARD_SIZE + TABLE_MIN_GAP) {
      if (!collides(x, y)) return { x, y };
    }
  }

  return { x: clampedX, y: clampedY };
}

/**
 * Menghitung posisi tampilan yang aman dari tabrakan untuk seluruh meja.
 */
export function computeSafeDisplayPositions(tables: any[]): Map<number, TablePosition> {
  const placedPx: Array<{ id: number; x: number; y: number }> = [];
  const result = new Map<number, TablePosition>();

  tables.forEach((t, idx) => {
    const hasSaved =
      typeof t.posX === 'number' &&
      typeof t.posY === 'number' &&
      (t.posX > 0 || t.posY > 0);

    const cols = 7;
    const defaultX = 24 + (idx % cols) * (TABLE_CARD_SIZE + 36);
    const defaultY = 24 + Math.floor(idx / cols) * (TABLE_CARD_SIZE + 36);

    const rawX = hasSaved ? pctToPxX(t.posX) : defaultX;
    const rawY = hasSaved ? pctToPxY(t.posY) : defaultY;

    const free = findNearestFreePositionPx(rawX, rawY, placedPx);
    placedPx.push({ id: t.id, x: free.x, y: free.y });
    result.set(t.id, {
      id: t.id,
      posX: pxToPctX(free.x),
      posY: pxToPctY(free.y)
    });
  });

  return result;
}

/**
 * Menyusun posisi meja otomatis berdasarkan preset ('zones' | 'grid' | 'u-shape').
 */
export function computeAutoArrangePositions(
  tables: any[],
  preset: 'zones' | 'grid' | 'u-shape' = 'zones'
): TablePosition[] {
  if (tables.length === 0) return [];

  if (preset === 'zones') {
    const groups = new Map<string, any[]>();
    for (const t of tables) {
      const zone = resolveTableZone(t);
      const list = groups.get(zone) || [];
      list.push(t);
      groups.set(zone, list);
    }

    const orderedZones = ['Indoor', 'VIP', 'Outdoor', 'Bar', 'Area Umum'].filter((z) => groups.has(z));
    for (const z of groups.keys()) {
      if (!orderedZones.includes(z)) orderedZones.push(z);
    }

    const placed: Array<{ id: number; x: number; y: number }> = [];
    const results: TablePosition[] = [];
    const cellW = TABLE_CARD_SIZE + 32;
    const cellH = TABLE_CARD_SIZE + 28;
    let cursorY = 28;

    for (const zoneName of orderedZones) {
      const list = groups.get(zoneName) || [];
      const cols = Math.min(7, Math.max(1, Math.floor((CANVAS_WIDTH - 48) / cellW)));

      list.forEach((t, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const targetX = 28 + col * cellW;
        const targetY = cursorY + row * cellH;
        const free = findNearestFreePositionPx(targetX, targetY, placed);
        placed.push({ id: t.id, x: free.x, y: free.y });
        results.push({ id: t.id, posX: pxToPctX(free.x), posY: pxToPctY(free.y) });
      });

      const rowsUsed = Math.max(1, Math.ceil(list.length / cols));
      cursorY += rowsUsed * cellH + 20;
    }

    return results;
  }

  if (preset === 'grid') {
    const cellW = TABLE_CARD_SIZE + 36;
    const cellH = TABLE_CARD_SIZE + 32;
    const cols = Math.min(7, Math.max(2, Math.min(tables.length, Math.floor((CANVAS_WIDTH - 48) / cellW))));
    const placed: Array<{ id: number; x: number; y: number }> = [];
    return tables.map((t, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const free = findNearestFreePositionPx(32 + col * cellW, 28 + row * cellH, placed);
      placed.push({ id: t.id, x: free.x, y: free.y });
      return { id: t.id, posX: pxToPctX(free.x), posY: pxToPctY(free.y) };
    });
  }

  // Bentuk U mengitari tepi kanvas tetap
  const placed: Array<{ id: number; x: number; y: number }> = [];
  const total = tables.length;
  return tables.map((t, idx) => {
    const step = idx / Math.max(1, total - 1);
    let tx = 36;
    let ty = 32;
    if (step < 0.34) {
      tx = 36;
      ty = 32 + (step / 0.34) * (CANVAS_HEIGHT - TABLE_CARD_SIZE - 80);
    } else if (step < 0.67) {
      tx = 36 + ((step - 0.34) / 0.33) * (CANVAS_WIDTH - TABLE_CARD_SIZE - 88);
      ty = CANVAS_HEIGHT - TABLE_CARD_SIZE - 48;
    } else {
      tx = CANVAS_WIDTH - TABLE_CARD_SIZE - 52;
      ty = CANVAS_HEIGHT - TABLE_CARD_SIZE - 48 - ((step - 0.67) / 0.33) * (CANVAS_HEIGHT - TABLE_CARD_SIZE - 80);
    }
    const free = findNearestFreePositionPx(tx, ty, placed);
    placed.push({ id: t.id, x: free.x, y: free.y });
    return { id: t.id, posX: pxToPctX(free.x), posY: pxToPctY(free.y) };
  });
}

/**
 * Menghitung posisi drag dengan Smart Alignment Guides (tepi & pusat) serta snap ke grid.
 */
export function computeDragWithAlignment(
  rawPxX: number,
  rawPxY: number,
  otherPositions: TablePosition[]
): { posX: number; posY: number; guides: AlignmentGuide[]; isOverlapping: boolean } {
  const maxX = CANVAS_WIDTH - TABLE_CARD_SIZE - 12;
  const maxY = CANVAS_HEIGHT - TABLE_CARD_SIZE - 12;

  let x = Math.max(12, Math.min(maxX, Math.round(rawPxX / SNAP_GRID_PX) * SNAP_GRID_PX));
  let y = Math.max(12, Math.min(maxY, Math.round(rawPxY / SNAP_GRID_PX) * SNAP_GRID_PX));

  const guides: AlignmentGuide[] = [];
  const threshold = 10;

  let bestDx = threshold + 1;
  let snapGuideX: number | null = null;
  let bestDy = threshold + 1;
  let snapGuideY: number | null = null;

  for (const other of otherPositions) {
    const ox = pctToPxX(other.posX);
    const oy = pctToPxY(other.posY);

    // Cek sejajar kiri, pusat, atau kanan
    const xChecks = [
      { diff: ox - x, targetX: ox, line: ox },
      { diff: (ox + TABLE_CARD_SIZE / 2) - (x + TABLE_CARD_SIZE / 2), targetX: ox, line: ox + TABLE_CARD_SIZE / 2 },
      { diff: (ox + TABLE_CARD_SIZE) - (x + TABLE_CARD_SIZE), targetX: ox, line: ox + TABLE_CARD_SIZE }
    ];
    for (const c of xChecks) {
      if (Math.abs(c.diff) < bestDx) {
        bestDx = Math.abs(c.diff);
        x = Math.max(12, Math.min(maxX, c.targetX));
        snapGuideX = c.line;
      }
    }

    // Cek sejajar atas, pusat, atau bawah
    const yChecks = [
      { diff: oy - y, targetY: oy, line: oy },
      { diff: (oy + TABLE_CARD_SIZE / 2) - (y + TABLE_CARD_SIZE / 2), targetY: oy, line: oy + TABLE_CARD_SIZE / 2 },
      { diff: (oy + TABLE_CARD_SIZE) - (y + TABLE_CARD_SIZE), targetY: oy, line: oy + TABLE_CARD_SIZE }
    ];
    for (const c of yChecks) {
      if (Math.abs(c.diff) < bestDy) {
        bestDy = Math.abs(c.diff);
        y = Math.max(12, Math.min(maxY, c.targetY));
        snapGuideY = c.line;
      }
    }
  }

  if (snapGuideX !== null) guides.push({ axis: 'x', px: snapGuideX });
  if (snapGuideY !== null) guides.push({ axis: 'y', px: snapGuideY });

  const isOverlapping = otherPositions.some((o) =>
    isBoxesOverlapping(x, y, pctToPxX(o.posX), pctToPxY(o.posY), 4)
  );

  return {
    posX: Number(((x / CANVAS_WIDTH) * 100).toFixed(2)),
    posY: Number(((y / CANVAS_HEIGHT) * 100).toFixed(2)),
    guides,
    isOverlapping
  };
}
