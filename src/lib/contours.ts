/**
 * Grid helpers shared by the header band (Ambiance) and the heat map: a separable Gaussian blur and
 * marching-squares contour lines. Grids are row-major, `w` columns by `h` rows.
 */

/** Gaussian blur (sigma in cells, kernel cut at 3 sigma, renormalised at the borders so mass is not lost there). */
export function gaussianBlur(src: ArrayLike<number>, w: number, h: number, sigma: number): Float32Array {
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k: number[] = [];
  for (let i = -r; i <= r; i++) k.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
  const pass = (from: ArrayLike<number>, horizontal: boolean) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0;
        let wsum = 0;
        for (let i = -r; i <= r; i++) {
          const [xx, yy] = horizontal ? [x + i, y] : [x, y + i];
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          sum += from[yy * w + xx] * k[i + r];
          wsum += k[i + r];
        }
        out[y * w + x] = sum / wsum;
      }
    }
    return out;
  };
  return pass(pass(src, true), false);
}

/**
 * Contour of `f` at `level` over a cols x rows grid of samples, as segments in grid units
 * (sample (i, j) is at x = i, y = j). Saddle cells get two segments.
 */
export function contour(
  f: (i: number, j: number) => number,
  cols: number,
  rows: number,
  level: number,
  seg: (x1: number, y1: number, x2: number, y2: number) => void,
): void {
  for (let y = 0; y < rows - 1; y++) {
    for (let x = 0; x < cols - 1; x++) {
      const a = f(x, y), b = f(x + 1, y), c = f(x + 1, y + 1), d = f(x, y + 1);
      const k = (a > level ? 8 : 0) | (b > level ? 4 : 0) | (c > level ? 2 : 0) | (d > level ? 1 : 0);
      if (k === 0 || k === 15) continue;
      const top = [x + (level - a) / (b - a), y], rgt = [x + 1, y + (level - b) / (c - b)];
      const bot = [x + (level - d) / (c - d), y + 1], lft = [x, y + (level - a) / (d - a)];
      // Corners a b / d c, bit set = above the level.
      const s = [[], [lft, bot], [bot, rgt], [lft, rgt], [top, rgt], [lft, top, bot, rgt], [top, bot], [lft, top],
        [lft, top], [top, bot], [lft, bot, top, rgt], [top, rgt], [lft, rgt], [bot, rgt], [lft, bot]][k];
      for (let i = 0; i < s.length; i += 2) seg(s[i][0], s[i][1], s[i + 1][0], s[i + 1][1]);
    }
  }
}
