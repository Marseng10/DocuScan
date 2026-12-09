"use strict";

/*
 * LiveFX - perhitungan filter manual murni di browser untuk pratinjau kamera realtime.
 * Seluruh operasi piksel, pembulatan, pembatasan (clamp), pengurutan (insertion sort),
 * akar kuadrat (Newton-Raphson), konvolusi, dan histogram ditulis tanpa fungsi Math.* bawaan.
 */
const LiveFX = (() => {
  // Pembulatan manual ke bilangan bulat terdekat (tanpa Math.round)
  function roundInt(v) {
    return v >= 0 ? (v + 0.5) | 0 : -(((-v) + 0.5) | 0);
  }

  // Pembatasan intensitas piksel ke 0..255 secara manual (tanpa Math.min / Math.max)
  function clamp255(v) {
    const iv = roundInt(v);
    if (iv < 0) return 0;
    if (iv > 255) return 255;
    return iv;
  }

  // Pembatasan indeks koordinat ke 0..high secara manual
  function clampIdx(idx, high) {
    if (idx < 0) return 0;
    if (idx > high) return high;
    return idx;
  }

  // Akar kuadrat manual dengan iterasi Newton-Raphson (tanpa Math.hypot / Math.sqrt)
  function manualSqrt(n) {
    if (n <= 0) return 0;
    let y = (n + 1) * 0.5;
    for (let iter = 0; iter < 16; iter++) {
      if (y === 0) return 0;
      const nxt = 0.5 * (y + n / y);
      let diff = nxt - y;
      if (diff < 0) diff = -diff;
      y = nxt;
      if (diff < 1e-6) break;
    }
    return y;
  }

  // Luminansi (BT.601): Y = 0.299R + 0.587G + 0.114B
  const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

  // Gaussian blur separabel 1D manual untuk kanal RGB
  function gaussianBlurRgb(src, w, h, kernel1d) {
    const tmp = new Float32Array(src.length);
    const out = new Uint8ClampedArray(src.length);
    const klen = kernel1d.length;
    const radius = (klen - 1) >> 1;
    const maxW = w - 1;
    const maxH = h - 1;

    let kSum = 0;
    for (let k = 0; k < klen; k++) kSum += kernel1d[k];

    // Tahap 1: Konvolusi horizontal
    for (let y = 0; y < h; y++) {
      const rowOffset = y * w * 4;
      for (let x = 0; x < w; x++) {
        let accR = 0, accG = 0, accB = 0;
        for (let k = 0; k < klen; k++) {
          const xx = clampIdx(x + k - radius, maxW);
          const idx = rowOffset + xx * 4;
          const weight = kernel1d[k];
          accR += src[idx] * weight;
          accG += src[idx + 1] * weight;
          accB += src[idx + 2] * weight;
        }
        const dst = rowOffset + x * 4;
        tmp[dst] = accR / kSum;
        tmp[dst + 1] = accG / kSum;
        tmp[dst + 2] = accB / kSum;
      }
    }

    // Tahap 2: Konvolusi vertikal
    for (let y = 0; y < h; y++) {
      const rowOffset = y * w * 4;
      for (let x = 0; x < w; x++) {
        let accR = 0, accG = 0, accB = 0;
        for (let k = 0; k < klen; k++) {
          const yy = clampIdx(y + k - radius, maxH);
          const idx = (yy * w + x) * 4;
          const weight = kernel1d[k];
          accR += tmp[idx] * weight;
          accG += tmp[idx + 1] * weight;
          accB += tmp[idx + 2] * weight;
        }
        const dst = rowOffset + x * 4;
        out[dst] = clamp255(accR / kSum);
        out[dst + 1] = clamp255(accG / kSum);
        out[dst + 2] = clamp255(accB / kSum);
        out[dst + 3] = 255;
      }
    }
    return out;
  }

  // Gaussian blur separabel 1D manual untuk 1 kanal grayscale
  function gaussianBlurGray(srcGray, w, h, kernel1d) {
    const tmp = new Float32Array(w * h);
    const out = new Uint8Array(w * h);
    const klen = kernel1d.length;
    const radius = (klen - 1) >> 1;
    const maxW = w - 1;
    const maxH = h - 1;

    let kSum = 0;
    for (let k = 0; k < klen; k++) kSum += kernel1d[k];

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = 0; k < klen; k++) {
          acc += srcGray[row + clampIdx(x + k - radius, maxW)] * kernel1d[k];
        }
        tmp[row + x] = acc / kSum;
      }
    }

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = 0; k < klen; k++) {
          acc += tmp[clampIdx(y + k - radius, maxH) * w + x] * kernel1d[k];
        }
        out[row + x] = clamp255(acc / kSum);
      }
    }
    return out;
  }

  // Koefisien binomial orde 20 (21 elemen) untuk Gaussian 21x21 pada efek Sketch, dibangun manual
  const KERNEL_5 = [1, 4, 6, 4, 1];
  const KERNEL_21 = (() => {
    let k = [1];
    for (let s = 0; s < 20; s++) {
      const nxt = [1];
      for (let j = 0; j < k.length - 1; j++) nxt.push(k[j] + k[j + 1]);
      nxt.push(1);
      k = nxt;
    }
    return k;
  })();

  const OPS = {
    // Brightness: C' = clamp(C + beta)
    brightness(img, v) {
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = clamp255(d[i] + v);
        d[i + 1] = clamp255(d[i + 1] + v);
        d[i + 2] = clamp255(d[i + 2] + v);
      }
      return d;
    },

    // Contrast: C' = clamp((C - 127.5) * faktor + 127.5) — selaras dengan rumus backend
    contrast(img, v) {
      let factor = v / 100;
      if (factor < 0.1) factor = 0.1;
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = clamp255((d[i] - 127.5) * factor + 127.5);
        d[i + 1] = clamp255((d[i + 1] - 127.5) * factor + 127.5);
        d[i + 2] = clamp255((d[i + 2] - 127.5) * factor + 127.5);
      }
      return d;
    },

    // Grayscale: R = G = B = luminansi BT.601
    grayscale(img) {
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const y = clamp255(lum(d, i));
        d[i] = y; d[i + 1] = y; d[i + 2] = y;
      }
      return d;
    },

    // Negative: C' = 255 - C
    negative(img) {
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = 255 - d[i];
        d[i + 1] = 255 - d[i + 1];
        d[i + 2] = 255 - d[i + 2];
      }
      return d;
    },

    // Threshold: Y > ambang -> 255, selain itu 0
    threshold(img, v) {
      const d = img.data;
      let t = v;
      if (t < 0) t = 0;
      if (t > 255) t = 255;
      for (let i = 0; i < d.length; i += 4) {
        const val = clamp255(lum(d, i)) > t ? 255 : 0;
        d[i] = val; d[i + 1] = val; d[i + 2] = val;
      }
      return d;
    },

    // Mirroring: tukar piksel kiri dan kanan secara manual
    mirroring(img) {
      const { data: d, w, h } = img;
      const half = w >> 1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < half; x++) {
          const a = (y * w + x) * 4;
          const b = (y * w + (w - 1 - x)) * 4;
          for (let c = 0; c < 4; c++) {
            const tmp = d[a + c];
            d[a + c] = d[b + c];
            d[b + c] = tmp;
          }
        }
      }
      return d;
    },

    // Gaussian Blur 5x5 manual dengan kernel binomial [1, 4, 6, 4, 1]
    blur(img) {
      return gaussianBlurRgb(img.data, img.w, img.h, KERNEL_5);
    },

    // Sharpening 3x3 manual: 5 * pusat - (atas + bawah + kiri + kanan)
    sharpen(img) {
      const { data: s, w, h } = img;
      const out = new Uint8ClampedArray(s.length);
      const maxH = h - 1, maxW = w - 1;
      for (let y = 0; y < h; y++) {
        const up = clampIdx(y - 1, maxH), dn = clampIdx(y + 1, maxH);
        for (let x = 0; x < w; x++) {
          const lf = clampIdx(x - 1, maxW), rt = clampIdx(x + 1, maxW);
          const i = (y * w + x) * 4;
          const iu = (up * w + x) * 4, id = (dn * w + x) * 4;
          const il = (y * w + lf) * 4, ir = (y * w + rt) * 4;
          for (let c = 0; c < 3; c++) {
            out[i + c] = clamp255(5 * s[i + c] - s[iu + c] - s[id + c] - s[il + c] - s[ir + c]);
          }
          out[i + 3] = 255;
        }
      }
      return out;
    },

    // Median Filter manual dengan Insertion Sort tanpa fungsi sort bawaan
    noise(img) {
      const { data: s, w, h } = img;
      const out = new Uint8ClampedArray(s.length);
      const win = new Uint8Array(9);
      const maxH = h - 1, maxW = w - 1;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          for (let c = 0; c < 3; c++) {
            let n = 0;
            for (let dy = -1; dy <= 1; dy++) {
              const yy = clampIdx(y + dy, maxH);
              for (let dx = -1; dx <= 1; dx++) {
                const xx = clampIdx(x + dx, maxW);
                const v = s[(yy * w + xx) * 4 + c];
                let j = n;
                n += 1;
                while (j > 0 && win[j - 1] > v) {
                  win[j] = win[j - 1];
                  j -= 1;
                }
                win[j] = v;
              }
            }
            out[i + c] = win[4];
          }
          out[i + 3] = 255;
        }
      }
      return out;
    },

    // Edge Detection Sobel X/Y 3x3 manual dengan akar Newton-Raphson manual (tanpa Math.hypot)
    edge(img) {
      const { data: s, w, h } = img;
      const total = w * h;
      const g = new Float32Array(total);
      for (let p = 0; p < total; p++) g[p] = clamp255(lum(s, p * 4));

      const out = new Uint8ClampedArray(s.length);
      const maxH = h - 1, maxW = w - 1;
      for (let y = 0; y < h; y++) {
        const up = clampIdx(y - 1, maxH) * w;
        const mid = y * w;
        const dn = clampIdx(y + 1, maxH) * w;
        for (let x = 0; x < w; x++) {
          const l = clampIdx(x - 1, maxW);
          const r = clampIdx(x + 1, maxW);
          const gx = (g[up + r] + 2 * g[mid + r] + g[dn + r]) - (g[up + l] + 2 * g[mid + l] + g[dn + l]);
          const gy = (g[dn + l] + 2 * g[dn + x] + g[dn + r]) - (g[up + l] + 2 * g[up + x] + g[up + r]);
          const mag = clamp255(manualSqrt(gx * gx + gy * gy) / 4);
          const i = (y * w + x) * 4;
          out[i] = mag; out[i + 1] = mag; out[i + 2] = mag;
          out[i + 3] = 255;
        }
      }
      return out;
    },

    // Pencil Sketch manual: grayscale -> negatif -> Gaussian 21x21 separabel -> color dodge
    sketch(img) {
      const { data: d, w, h } = img;
      const total = w * h;
      const gray = new Uint8Array(total);
      const inv = new Uint8Array(total);
      for (let p = 0; p < total; p++) {
        const y = clamp255(lum(d, p * 4));
        gray[p] = y;
        inv[p] = 255 - y;
      }
      const blurred = gaussianBlurGray(inv, w, h, KERNEL_21);
      const out = new Uint8ClampedArray(d.length);
      for (let p = 0; p < total; p++) {
        const den = 255 - blurred[p];
        const v = den <= 0 ? 255 : clamp255((gray[p] * 255) / den);
        const i = p * 4;
        out[i] = v; out[i + 1] = v; out[i + 2] = v;
        out[i + 3] = 255;
      }
      return out;
    },

    // Histogram Equalization manual dengan CDF & LUT 256 tingkat
    equalize(img) {
      const d = img.data, total = d.length / 4;
      const ys = new Uint8Array(total);
      const hist = new Uint32Array(256);
      for (let p = 0; p < total; p++) {
        const y = clamp255(lum(d, p * 4));
        ys[p] = y;
        hist[y] += 1;
      }
      const cdf = new Uint32Array(256);
      let acc = 0, cdfMin = 0;
      for (let v = 0; v < 256; v++) {
        acc += hist[v];
        cdf[v] = acc;
        if (cdfMin === 0 && acc > 0) cdfMin = acc;
      }
      let span = total - cdfMin;
      if (span < 1) span = 1;
      const lut = new Uint8Array(256);
      for (let v = 0; v < 256; v++) {
        lut[v] = clamp255(((cdf[v] - cdfMin) * 255) / span);
      }
      for (let p = 0; p < total; p++) {
        const oldLum = ys[p] < 1 ? 1 : ys[p];
        const scale = lut[ys[p]] / oldLum;
        const i = p * 4;
        d[i] = clamp255(d[i] * scale);
        d[i + 1] = clamp255(d[i + 1] * scale);
        d[i + 2] = clamp255(d[i + 2] * scale);
      }
      return d;
    },
  };

  /** Terapkan daftar [{op, value}] secara berurutan pada ImageData. */
  function run(imageData, list) {
    const img = { data: imageData.data, w: imageData.width, h: imageData.height };
    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx];
      const fn = OPS[item.op];
      if (fn) img.data = fn(img, item.value);
    }
    return new ImageData(img.data, img.w, img.h);
  }

  /** Histogram manual 256 bin untuk R, G, B, dan grayscale. */
  function histogram(data) {
    const r = [], g = [], b = [], gray = [];
    for (let k = 0; k < 256; k++) { r[k] = 0; g[k] = 0; b[k] = 0; gray[k] = 0; }
    for (let i = 0; i < data.length; i += 4) {
      r[data[i]] += 1;
      g[data[i + 1]] += 1;
      b[data[i + 2]] += 1;
      gray[clamp255(lum(data, i))] += 1;
    }
    return { r, g, b, gray };
  }

  return { run, histogram, OPS };
})();

if (typeof module !== "undefined") module.exports = LiveFX;
