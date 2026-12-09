"use strict";

// ===== DocuScan: logika antarmuka =====
// Mengatur: mode kamera live dan mode gambar, riwayat (undo/reset), histogram, seret-lepas, unduh.
// Bergantung pada: live.js (objek LiveFX) dan endpoint POST /process di app.py.
// Singkatan: $ = ambil SATU elemen, $$ = ambil SEMUA elemen (array) berdasarkan selector CSS.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// Konstanta pengaturan (ubah di sini untuk menyetel performa).
const MAX_SIDE = 1600; // gambar besar diperkecil agar proses server tetap cepat
const LIVE_WIDTH = 480; // lebar bingkai kamera untuk pemrosesan realtime
const LIVE_INTERVAL = 50; // ms antar bingkai (maks. ~20 fps)

// Nama tampilan tiap operasi, dipakai untuk label riwayat (trail).
const NAMES = {
  grayscale: "Grayscale", negative: "Negative", sketch: "Sketch", blur: "Blur",
  sharpen: "Sharpening", noise: "Noise Reduction", equalize: "Equalization",
  edge: "Edge Detection", mirroring: "Mirroring", threshold: "Threshold",
};

// Operasi yang termasuk FILTER (tombol chip). Filter TIDAK ditumpuk: memilih filter baru menggantikan filter
// sebelumnya. Brightness, Contrast, dan Threshold adalah penyesuaian (slider) dan tetap ditumpuk.
const FILTERS = new Set(["grayscale", "negative", "sketch", "blur", "sharpen", "noise", "equalize", "edge", "mirroring"]);

// Konfigurasi 3 slider:
//  def = nilai awal, input = elemen slider, out = elemen teks nilai, fmt = cara menampilkan nilai.
const ADJUST = {
  brightness: { def: 0, input: $("#brightness"), out: $("#brightnessVal"), fmt: (v) => (v > 0 ? "+" : "") + v },
  contrast:   { def: 100, input: $("#contrast"), out: $("#contrastVal"), fmt: (v) => v + "%" },
  threshold:  { def: 128, input: $("#threshold"), out: $("#thresholdVal"), fmt: (v) => String(v) },
};

// Teks bantuan di panel alat untuk setiap mode.
const HINTS = {
  idle: "Unggah gambar atau nyalakan kamera untuk mulai.",
  live: "Kamera aktif: filter dan slider tampil langsung. Hanya satu filter aktif; klik lagi untuk mematikannya, lalu tekan Ambil foto.",
  image: "Filter tidak ditumpuk: filter baru menggantikan filter sebelumnya (klik lagi untuk mematikan). Penyesuaian tetap ditumpuk. Gunakan Urungkan atau Reset untuk kembali.",
};

// Kumpulan referensi elemen UI agar DOM tidak dicari berulang kali.
const ui = {
  fileInput: $("#fileInput"), panel: $("#panel"),
  video: $("#video"), liveCanvas: $("#liveCanvas"),
  originalImg: $("#originalImg"), resultImg: $("#resultImg"), badge: $("#badge"),
  trail: $("#trail"), size: $("#size"),
  modePill: $("#modePill"), modeText: $("#modeText"), modeHint: $("#modeHint"),
  cameraBtn: $("#cameraBtn"), cameraLbl: $("#cameraLbl"),
  undo: $("#undoBtn"), reset: $("#resetBtn"), download: $("#downloadBtn"),
  capture: $("#captureBtn"), stop: $("#stopBtn"),
  histPrimaryBefore: $("#histPrimaryBefore"), histPrimaryAfter: $("#histPrimaryAfter"),
  histPrimaryBeforeTitle: $("#histPrimaryBeforeTitle"), histPrimaryAfterTitle: $("#histPrimaryAfterTitle"),
  histSecondaryBefore: $("#histSecondaryBefore"), histSecondaryAfter: $("#histSecondaryAfter"),
  histSecondaryBeforeTitle: $("#histSecondaryBeforeTitle"), histSecondaryAfterTitle: $("#histSecondaryAfterTitle"),
  histSecondaryLabel: $("#histSecondaryLabel"), histMoreDetails: $("#histMoreDetails"),
  histBeforeR: $("#histBeforeR"), histAfterR: $("#histAfterR"),
  histBeforeG: $("#histBeforeG"), histAfterG: $("#histAfterG"),
  histBeforeB: $("#histBeforeB"), histAfterB: $("#histAfterB"),
  algorithmInfo: $("#algorithmInfo"), kernelTitle: $("#kernelTitle"), kernelMatrix: $("#kernelMatrix"),
  kernelBadges: $("#kernelBadges"), kernelFormulaWrap: $("#kernelFormulaWrap"), kernelFormula: $("#kernelFormula"),
  kernelSteps: $("#kernelSteps"),
  statsBody: $("#statsBody"), baStage: $("#baStage"), baOriginal: $("#baOriginal"), baResult: $("#baResult"),
  baBefore: $("#baBefore"), baDivider: $("#baDivider"), baSlider: $("#baSlider"), baValue: $("#baValue"),
  toast: $("#toast"),
};

/*
 * steps  : riwayat hasil {image, hist, label, path, filter} untuk mode gambar (diproses OpenCV di server)
 *           path = daftar label proses yang membentuk gambar ini, filter = nama filter yang sedang aktif (atau null)
 * preview: hasil sementara dari slider (mode gambar)
 * live   : kamera menyala; liveOrder = urutan filter yang aktif pada video
 */
// State tunggal aplikasi (satu sumber kebenaran). Setiap perubahan diikuti pemanggilan render().
//  size = ukuran gambar, token = penanda pratinjau terbaru,
//  pending = jumlah request berjalan, busy = rantai operasi sedang berjalan.
const state = {
  steps: [], size: { w: 0, h: 0 }, preview: null,
  token: 0, pending: 0, busy: false,
  live: false, liveOrder: [],
  histMode: "rgb",
};
// Pintasan: current() = langkah terakhir riwayat (hasil saat ini),
// shown() = yang sedang ditampilkan (pratinjau slider bila ada, jika tidak langkah terakhir).
const current = () => state.steps[state.steps.length - 1];
const shown = () => state.preview || current();

/* ---------- Utilitas UI ---------- */
// Notifikasi (toast): tampilkan pesan lalu hilang otomatis setelah 3,5 detik.
// clearTimeout mencegah timer lama menutup pesan yang baru.
let toastTimer;
function toast(message) {
  ui.toast.textContent = message;
  ui.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove("show"), 3500);
}

// Ganti src <img> hanya jika berubah, agar browser tidak memuat ulang atau berkedip tanpa perlu.
function setSrc(img, url) {
  if (img._src !== url) { img._src = url; img.src = url; }
}

// Membuat teks label untuk riwayat, misalnya "Brightness +20" atau "Blur".
function labelFor(op, value) {
  if (op === "brightness") return "Brightness " + ADJUST.brightness.fmt(value);
  if (op === "contrast") return "Contrast " + value + "%";
  if (op === "threshold") return "Threshold " + value;
  return NAMES[op] || op;
}

// Pesan standar jika pengguna memakai alat sebelum ada gambar atau kamera.
const needSource = () => toast("Unggah gambar atau nyalakan kamera terlebih dahulu.");

/* ---------- API ---------- */
// Memanggil server: POST /process dengan gambar (data URL), nama operasi, dan nilai.
// Mengembalikan {image, histogram}. Counter 'pending' menyalakan progress bar selama ada request berjalan.
async function api(operation, value, image) {
  state.pending++;
  document.body.classList.add("busy");
  try {
    const res = await fetch("/process", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image, operation, value }),
    });
    // .catch(() => ({})): jika respons bukan JSON valid, tetap lanjut dengan objek kosong.
    const data = await res.json().catch(() => ({}));
    // Status bukan 2xx → lempar error; pesan dari server ditampilkan ke pengguna.
    if (!res.ok) throw new Error(data.error || "Proses gagal.");
    return data;
  // finally selalu dijalankan: kurangi counter dan matikan progress bar bila tidak ada request tersisa.
  } finally {
    if (--state.pending === 0) document.body.classList.remove("busy");
  }
}

/* ---------- Render ---------- */
// render(): menyelaraskan seluruh tampilan dengan state saat ini (dipanggil setiap state berubah).
// Tiga mode: 'live' (kamera), 'image' (gambar dimuat), 'idle' (belum ada apa-apa).
function render() {
  const { live } = state;
  const has = state.steps.length > 0;
  const mode = live ? "live" : has ? "image" : "idle";

  // Class pada <body> dipakai CSS untuk menampilkan atau menyembunyikan elemen (video, canvas, img, placeholder).
  document.body.classList.toggle("live", live);
  document.body.classList.toggle("has-image", has);
  ui.panel.classList.toggle("idle", mode === "idle");
  ui.modePill.dataset.state = mode;
  ui.modeText.textContent = { idle: "Siap", live: "Kamera live", image: "Gambar dimuat" }[mode];
  ui.modeHint.textContent = HINTS[mode];

  // Tombol kamera: tampil "aktif" dan teksnya berganti saat kamera menyala.
  ui.cameraBtn.classList.toggle("on", live);
  ui.cameraLbl.textContent = live ? "Matikan kamera" : "Kamera";
  // Undo dan Reset butuh minimal 2 langkah riwayat (asli + 1 proses). Semua tombol edit nonaktif saat live.
  ui.undo.disabled = live || state.steps.length < 2;
  ui.reset.disabled = live || state.steps.length < 2;
  ui.download.disabled = live || !has;

  // Filter yang sedang aktif (pada video live maupun pada gambar) terlihat sebagai tombol "ditekan".
  $$("[data-op]").forEach((b) => b.setAttribute("aria-pressed", String(live ? state.liveOrder.includes(b.dataset.op) : has && current().filter === b.dataset.op)));

  // Tombol di bawah slider: mode live hanya threshold (aktif/nonaktif), mode gambar "Terapkan".
  $$("[data-apply]").forEach((b) => {
    const op = b.dataset.apply;
    if (live) {
      b.hidden = op !== "threshold";
      b.disabled = false;
      b.textContent = state.liveOrder.includes("threshold") ? "Matikan" : "Aktifkan";
    } else {
      b.hidden = false;
      b.textContent = "Terapkan";
      b.disabled = !(state.preview && state.preview.op === op);
    }
  });

  // --- Mode live: tampilkan daftar filter aktif & visualisasi kernel realtime ---
  if (live) {
    const names = state.liveOrder.map((op) => labelFor(op, Number(ADJUST.threshold.input.value)));
    ui.trail.textContent = ["Live", ...names].join("  ›  ");
    document.body.classList.add("live");
    ui.size.textContent = ui.video.videoWidth ? ui.video.videoWidth + " × " + ui.video.videoHeight + " px" : "";
    ui.badge.textContent = "Live";
    ui.badge.hidden = false;
    const activeList = liveList();
    const lastOp = activeList.length ? activeList[activeList.length - 1] : { op: "original", value: 0 };
    renderKernel(clientOperationDetails(lastOp.op, lastOp.value));
    return; // histogram digambar oleh loop live
  }

  // --- Mode gambar atau idle: badge "Pratinjau" hanya tampil saat pratinjau slider aktif ---
  ui.badge.textContent = "Pratinjau";
  ui.badge.hidden = !state.preview;

  // Belum ada gambar: kosongkan info dan histogram.
  if (!has) {
    ui.trail.textContent = "";
    ui.size.textContent = "";
    drawHistograms(null, null);
    renderStatistics(null, null);
    renderKernel(null);
    return;
  }

  // Kolom Input selalu menampilkan gambar asli (langkah pertama).
  // Kolom Hasil menampilkan pratinjau bila ada, jika tidak langkah terakhir.
  const view = shown();
  setSrc(ui.originalImg, state.steps[0].image);
  setSrc(ui.resultImg, view.image);
  setSrc(ui.baOriginal, state.steps[0].image);
  setSrc(ui.baResult, view.image);
  updateBeforeAfter(Number(ui.baSlider.value));

  // Trail: proses yang membentuk gambar saat ini ("Asli › Grayscale › ...") ditambah pratinjau yang belum diterapkan.
  const trail = [...current().path];
  if (state.preview) trail.push(labelFor(state.preview.op, state.preview.value) + " (pratinjau)");
  ui.trail.textContent = trail.join("  ›  ");
  ui.size.textContent = state.size.w + " × " + state.size.h + " px";
  // Histogram sesuai gambar yang sedang ditampilkan.
  drawHistograms(view.hist, state.steps[0].hist);
  renderStatistics(view.statistics, state.steps[0].statistics);
  renderKernel(view.details);
}

/* ---------- Histogram sebelum dan sesudah ---------- */
const GRAY_OPS = new Set(["grayscale", "threshold", "sketch", "edge", "equalize"]);
let lastHist = null, lastBeforeHist = null;

function setHistMode(mode) {
  state.histMode = mode === "gray" ? "gray" : "rgb";
  $$("[data-hist-mode]").forEach((btn) => {
    const active = btn.dataset.histMode === state.histMode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  drawHistograms(lastHist, lastBeforeHist);
}

function autoSelectHistMode(op) {
  const target = GRAY_OPS.has(op) ? "gray" : "rgb";
  if (state.histMode !== target) {
    state.histMode = target;
    $$("[data-hist-mode]").forEach((btn) => {
      const active = btn.dataset.histMode === state.histMode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }
}

function maxSeriesValue(series) {
  let maxVal = 1;
  if (!series) return maxVal;
  for (let sIdx = 0; sIdx < series.length; sIdx++) {
    const arr = series[sIdx].d;
    if (!arr) continue;
    for (let i = 0; i < arr.length; i++) {
      if (arr[i] > maxVal) maxVal = arr[i];
    }
  }
  return maxVal;
}

function drawChart(canvas, series) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const css = getComputedStyle(document.documentElement);
  const line = css.getPropertyValue("--line").trim();
  const muted = css.getPropertyValue("--muted").trim();
  const pad = { t: 8, r: 6, b: 20, l: 6 };
  const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  const max = maxSeriesValue(series);

  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = Math.round(pad.t + (ph * i) / 3) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.l, y);
    ctx.lineTo(w - pad.r, y);
    ctx.stroke();
  }

  for (const s of series || []) {
    if (!s.d) continue;
    ctx.beginPath();
    for (let i = 0; i < s.d.length; i++) {
      const v = s.d[i];
      const x = pad.l + (pw * i) / 255;
      const y = pad.t + ph * (1 - v / max);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = s.c;
    ctx.lineWidth = 1.35;
    ctx.stroke();
  }

  ctx.fillStyle = muted;
  ctx.font = "11px sans-serif";
  ctx.textAlign = "left"; ctx.fillText("0", pad.l, h - 5);
  ctx.textAlign = "center"; ctx.fillText("128", pad.l + pw / 2, h - 5);
  ctx.textAlign = "right"; ctx.fillText("255", w - pad.r, h - 5);
}

function drawHistograms(after, before) {
  lastHist = after || null;
  lastBeforeHist = before || null;
  const grayColor = getComputedStyle(document.documentElement).getPropertyValue("--gray-line").trim() || "#3f5a49";
  const rgbSeries = (h) => (h ? [{ d: h.r, c: "#ef4444" }, { d: h.g, c: "#22c55e" }, { d: h.b, c: "#3b82f6" }] : []);
  const graySeries = (h) => (h ? [{ d: h.gray, c: grayColor }] : []);

  const isGray = state.histMode === "gray";
  const primaryLabel = isGray ? "Grayscale" : "RGB";
  const secondaryLabel = isGray ? "RGB" : "Grayscale";

  if (ui.histPrimaryBeforeTitle) ui.histPrimaryBeforeTitle.textContent = "Sebelum · " + primaryLabel;
  if (ui.histPrimaryAfterTitle) ui.histPrimaryAfterTitle.textContent = "Sesudah · " + primaryLabel;
  if (ui.histSecondaryBeforeTitle) ui.histSecondaryBeforeTitle.textContent = "Sebelum · " + secondaryLabel;
  if (ui.histSecondaryAfterTitle) ui.histSecondaryAfterTitle.textContent = "Sesudah · " + secondaryLabel;
  if (ui.histSecondaryLabel) ui.histSecondaryLabel.textContent = secondaryLabel + " & Kanal R / G / B";

  // 2 Histogram utama yang selalu tampil: Sebelum vs Sesudah
  drawChart(ui.histPrimaryBefore, isGray ? graySeries(before) : rgbSeries(before));
  drawChart(ui.histPrimaryAfter, isGray ? graySeries(after) : rgbSeries(after));

  // Histogram lainnya di dalam panel minimize (digambar saat dibuka agar ukuran canvas akurat)
  if (ui.histMoreDetails && ui.histMoreDetails.open) {
    drawChart(ui.histSecondaryBefore, isGray ? rgbSeries(before) : graySeries(before));
    drawChart(ui.histSecondaryAfter, isGray ? rgbSeries(after) : graySeries(after));
    drawChart(ui.histBeforeR, before ? [{ d: before.r, c: "#ef4444" }] : []);
    drawChart(ui.histAfterR, after ? [{ d: after.r, c: "#ef4444" }] : []);
    drawChart(ui.histBeforeG, before ? [{ d: before.g, c: "#22c55e" }] : []);
    drawChart(ui.histAfterG, after ? [{ d: after.g, c: "#22c55e" }] : []);
    drawChart(ui.histBeforeB, before ? [{ d: before.b, c: "#3b82f6" }] : []);
    drawChart(ui.histAfterB, after ? [{ d: after.b, c: "#3b82f6" }] : []);
  }
}
function renderStatistics(after, before) {
  if (!ui.statsBody) return;
  if (!after || !before) {
    ui.statsBody.innerHTML = '<tr><td colspan="5">Statistik akan muncul setelah gambar diproses.</td></tr>';
    return;
  }
  const labels = {r:"Merah (R)", g:"Hijau (G)", b:"Biru (B)", gray:"Grayscale"};
  ui.statsBody.innerHTML = Object.keys(labels).map((key) => {
    const a=after[key], b=before[key];
    return `<tr><th>${labels[key]}</th><td>${b.min} → ${a.min}</td><td>${b.max} → ${a.max}</td><td>${b.mean} → ${a.mean}</td><td>${b.stddev} → ${a.stddev}</td></tr>`;
  }).join("");
}
/* ---------- Visualisasi Kernel & Operasi ---------- */
const PASCAL_21 = (() => {
  let k = [1];
  for (let s = 0; s < 20; s++) {
    const nxt = [1];
    for (let j = 0; j < k.length - 1; j++) nxt.push(k[j] + k[j + 1]);
    nxt.push(1);
    k = nxt;
  }
  return k;
})();

const CLIENT_DETAILS = {
  original: {
    op: "original", name: "Gambar Asli", category: "Identitas (1×1)", kernel: "Identitas 1 × 1",
    formula: "P'(x, y) = P(x, y)", matrix: [[1]], matrix_label: "Kernel Identitas",
    parameter: "Setiap piksel (R, G, B) disalin langsung tanpa perubahan intensitas.",
    steps: ["Baca piksel P(x, y)", "Salin (R, G, B) ke matriks keluaran"], hist_mode: "rgb",
  },
  grayscale: {
    op: "grayscale", name: "Grayscale (Luminansi BT.601)", category: "Transformasi Titik (1×3)", kernel: "Vektor Bobot RGB",
    formula: "Y = clamp(0,299·R + 0,587·G + 0,114·B)",
    vector: [{ label: "R", weight: "0,299", tone: "r" }, { label: "G", weight: "0,587", tone: "g" }, { label: "B", weight: "0,114", tone: "b" }],
    parameter: "Menggabungkan tiga kanal warna sesuai sensitivitas mata manusia terhadap hijau, merah, dan biru.",
    steps: ["Kalikan R×0,299 + G×0,587 + B×0,114", "Bulatkan & batasi ke 0..255", "Salin (Y, Y, Y) ke RGB"], hist_mode: "gray",
  },
  brightness: {
    op: "brightness", name: "Brightness (Kecerahan)", category: "Operasi Titik Per Piksel", kernel: "Offset Skalar (+β)",
    formula: "C'(x, y) = clamp(C(x, y) + β)",
    parameter: "Menggeser seluruh intensitas kanal R, G, dan B sebesar nilai β (-100 sampai +100).",
    steps: ["Ambil nilai R, G, B pada (x, y)", "Tambahkan konstanta β ke tiap kanal", "Clamp hasil ke rentang 0..255"], hist_mode: "rgb",
  },
  contrast: {
    op: "contrast", name: "Contrast (Peregangan Kontras)", category: "Operasi Titik Per Piksel", kernel: "Pengali Titik Tengah 127,5",
    formula: "C'(x, y) = clamp((C(x, y) − 127,5) × α + 127,5)",
    parameter: "Meregangkan atau merapatkan jarak intensitas terhadap titik tengah 127,5 dengan faktor α = nilai / 100.",
    steps: ["Hitung jarak piksel dari 127,5", "Kalikan jarak dengan faktor α", "Kembalikan +127,5 lalu clamp 0..255"], hist_mode: "rgb",
  },
  threshold: {
    op: "threshold", name: "Threshold (Binerisasi)", category: "Segmentasi Titik", kernel: "Fungsi Langkah (Step T)",
    formula: "B(x, y) = 255 jika Y(x, y) > T, selain itu 0",
    parameter: "Memisahkan latar dan objek dokumen menjadi hitam-putih murni berdasarkan nilai ambang T.",
    steps: ["Hitung luminansi Y = 0,299R + 0,587G + 0,114B", "Bandingkan Y terhadap ambang T", "Set piksel ke 255 (putih) atau 0 (hitam)"], hist_mode: "gray",
  },
  noise: {
    op: "noise", name: "Noise Reduction (Median Filter)", category: "Filter Non-Linear (Order-Statistic)", kernel: "Jendela Tetangga 5 × 5", kind: "window",
    formula: "C'(x, y) = Median(W₅ₓ₅)[indeks ke-12]",
    matrix: [
      ["p₀", "p₁", "p₂", "p₃", "p₄"], ["p₅", "p₆", "p₇", "p₈", "p₉"],
      ["p₁₀", "p₁₁", "p₁₂★", "p₁₃", "p₁₄"], ["p₁₅", "p₁₆", "p₁₇", "p₁₈", "p₁₉"], ["p₂₀", "p₂₁", "p₂₂", "p₂₃", "p₂₄"],
    ],
    matrix_label: "Jendela Sampel 5 × 5 (25 Tetangga)",
    parameter: "Bukan perkalian bobot konvolusi: 25 piksel tetangga per kanal diurutkan dengan Insertion Sort manual lalu diambil nilai tengahnya (urutan ke-13 / indeks 12).",
    steps: ["Kumpulkan 25 piksel tetangga 5×5 per kanal", "Urutkan menaik dengan Insertion Sort manual", "Ambil elemen tengah (indeks 12) sebagai piksel baru"], hist_mode: "rgb",
  },
  blur: {
    op: "blur", name: "Gaussian Blur", category: "Konvolusi Spasial Low-Pass", kernel: "Gaussian 5 × 5 (÷ 256)", kind: "convolution",
    divisor: 256, kernel_1d: [1, 4, 6, 4, 1], formula: "G(x, y) = (1 / 256) × ∑∑ I(x+i, y+j) · K(i, j)",
    matrix: [[1, 4, 6, 4, 1], [4, 16, 24, 16, 4], [6, 24, 36, 24, 6], [4, 16, 24, 16, 4], [1, 4, 6, 4, 1]],
    matrix_label: "Matriks Gaussian 5 × 5",
    parameter: "Dibangun dari outer-product vektor binomial [1, 4, 6, 4, 1]ᵀ × [1, 4, 6, 4, 1] dengan jumlah bobot 256 (piksel pusat berbobot paling besar = 36/256).",
    steps: ["Konvolusi horizontal 1D dengan [1, 4, 6, 4, 1] ÷ 16", "Konvolusi vertikal 1D dengan [1, 4, 6, 4, 1] ÷ 16", "Clamp hasil tiap kanal RGB ke 0..255"], hist_mode: "rgb",
  },
  sketch: {
    op: "sketch", name: "Pencil Sketch", category: "Pipeline Multi-Tahap + Konvolusi 21×21", kernel: "Gaussian Separabel 21 × 21", kind: "separable_large",
    kernel_1d: PASCAL_21, divisor_1d: "1.048.576 (2²⁰)",
    formula: "S(x, y) = clamp( Y(x, y) × 255 / (255 − Blur₂₁ₓ₂₁(255 − Y)) )",
    parameter: "Menggunakan vektor Gaussian binomial orde-20 sepanjang 21 elemen (jumlah bobot 1D = 2²⁰, setara matriks 21×21 berjumlah 2⁴⁰) yang dipadukan dengan Color Dodge.",
    steps: ["Ubah citra ke Grayscale (Y)", "Inversi menjadi Negatif (255 − Y)", "Konvolusi Gaussian separabel 21×21", "Color Dodge: Y × 255 ÷ (255 − hasil blur)"], hist_mode: "gray",
  },
  negative: {
    op: "negative", name: "Negative (Inversi Citra)", category: "Operasi Titik Per Kanal", kernel: "Inversi Linear",
    formula: "C'(x, y) = 255 − C(x, y)",
    parameter: "Membalik distribusi terang-gelap pada masing-masing kanal R, G, dan B secara simetris.",
    steps: ["Baca nilai R, G, B pada (x, y)", "Hitung 255 − R, 255 − G, 255 − B"], hist_mode: "rgb",
  },
  mirroring: {
    op: "mirroring", name: "Mirroring (Pencerminan Horizontal)", category: "Transformasi Geometri 2D", kernel: "Matriks Refleksi Horizontal", kind: "transform",
    formula: "P'(x, y) = P(lebar − 1 − x, y)", matrix: [[-1, 0, "W−1"], [0, 1, 0], [0, 0, 1]],
    matrix_label: "Matriks Transformasi Koordinat [x', y', 1]ᵀ",
    parameter: "Membalik urutan koordinat horizontal x menggunakan perulangan indeks mundur tanpa mengubah intensitas piksel.",
    steps: ["Iterasi baris y dari 0 sampai tinggi−1", "Salin piksel dari kolom lebar−1−x ke kolom x"], hist_mode: "rgb",
  },
  edge: {
    op: "edge", name: "Edge Detection (Operator Sobel)", category: "Konvolusi Gradien Orde Pertama", kernel: "Sobel Gx & Gy 3 × 3", kind: "dual_convolution",
    formula: "M(x, y) = clamp( √(Gx² + Gy²) / 4 )",
    matrix: [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]], matrix_label: "Kernel Sobel Horizontal (Gx)",
    matrix_y: [[-1, -2, -1], [0, 0, 0], [1, 2, 1]], matrix_y_label: "Kernel Sobel Vertikal (Gy)",
    parameter: "Menghitung turunan intensitas arah horizontal (Gx) dan vertikal (Gy) secara bertanda, lalu menggabungkan magnitudenya dengan akar kuadrat Newton-Raphson manual.",
    steps: ["Konversi ke Grayscale", "Konvolusi bertanda dengan Sobel X (Gx) dan Sobel Y (Gy)", "Hitung √(Gx² + Gy²) ÷ 4 dengan Newton-Raphson manual"], hist_mode: "gray",
  },
  equalize: {
    op: "equalize", name: "Histogram Equalization", category: "Pemetaan Kumulatif Global (LUT)", kernel: "Tabel Pemetaan CDF 256-Bin",
    formula: "LUT[v] = clamp( (CDF[v] − CDF_min) × 255 / (N − CDF_min) )",
    parameter: "Meratakan sebaran kontras global dengan memetakan fungsi distribusi kumulatif (CDF) luminansi menjadi rentang penuh 0–255.",
    steps: ["Hitung histogram 256-bin luminansi", "Akumulasi tabel CDF & cari CDF_min > 0", "Bentuk LUT[0..255] lalu skalakan RGB dengan Y_baru / Y_lama"], hist_mode: "gray",
  },
  sharpen: {
    op: "sharpen", name: "Sharpening (Laplacian High-Boost)", category: "Konvolusi Spasial High-Pass", kernel: "Kernel Sharpen 3 × 3", kind: "convolution",
    divisor: 1, formula: "S(x, y) = clamp( 5·P(x,y) − P(x−1,y) − P(x+1,y) − P(x,y−1) − P(x,y+1) )",
    matrix: [[0, -1, 0], [-1, 5, -1], [0, -1, 0]], matrix_label: "Matriks Sharpening 3 × 3 (Jumlah Bobot = 1)",
    parameter: "Memperkuat piksel pusat (+5) dan mengurangi empat tetangga ortogonal (-1) untuk mempertegas tepi huruf/dokumen sambil menjaga kecerahan rata-rata.",
    steps: ["Ambil piksel pusat & 4 tetangga atas/bawah/kiri/kanan", "Hitung 5×pusat − jumlah 4 tetangga per kanal RGB", "Clamp hasil konvolusi ke 0..255"], hist_mode: "rgb",
  },
};

function clientOperationDetails(op, value) {
  const base = CLIENT_DETAILS[op];
  if (!base) return null;
  const info = { ...base };
  if (op === "brightness") {
    const sign = value >= 0 ? "+" : "−";
    const absV = value >= 0 ? value : -value;
    info.active_param = `β = ${value > 0 ? "+" : ""}${value}`;
    info.formula = `C'(x, y) = clamp(C(x, y) ${sign} ${absV})`;
  } else if (op === "contrast") {
    const factor = Math.max(0.1, value / 100);
    const fStr = factor.toFixed(2);
    info.active_param = `α = ${fStr} (${value}%)`;
    info.formula = `C'(x, y) = clamp((C(x, y) − 127,5) × ${fStr} + 127,5)`;
  } else if (op === "threshold") {
    const t = Math.max(0, Math.min(255, value));
    info.active_param = `Ambang T = ${t}`;
    info.formula = `B(x, y) = 255 jika Y(x, y) > ${t}, selain itu 0`;
  }
  return info;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildTransferCurveSvg(op, details) {
  // Gambar kurva fungsi pemetaan intensitas Input (0..255) -> Output (0..255) untuk operasi titik
  let beta = 0, alpha = 1, thresh = 128;
  if (details.active_param) {
    const numMatch = details.active_param.match(/[-+]?\d+(\.\d+)?/);
    if (numMatch) {
      const parsed = Number(numMatch[0]);
      if (op === "brightness") beta = parsed;
      else if (op === "contrast") alpha = parsed;
      else if (op === "threshold") thresh = parsed;
    }
  }
  const W = 210, H = 120, pad = 22;
  const pw = W - pad * 2, ph = H - pad * 1.4;
  const x0 = pad + 6, y0 = 10;
  const pts = [];
  for (let x = 0; x <= 255; x += 3) {
    let y = x;
    if (op === "negative") y = 255 - x;
    else if (op === "brightness") y = Math.max(0, Math.min(255, x + beta));
    else if (op === "contrast") y = Math.max(0, Math.min(255, (x - 127.5) * alpha + 127.5));
    else if (op === "threshold") y = x > thresh ? 255 : 0;
    else if (op === "equalize") {
      // Kurva S-CDF ilustratif pemetaan kontras kumulatif
      const norm = x / 255;
      y = Math.round((norm * norm * (3 - 2 * norm)) * 255);
    }
    const px = (x0 + (x / 255) * pw).toFixed(1);
    const py = (y0 + ph - (y / 255) * ph).toFixed(1);
    pts.push(`${px},${py}`);
  }
  const diagStart = `${x0},${(y0 + ph).toFixed(1)}`;
  const diagEnd = `${(x0 + pw).toFixed(1)},${y0}`;
  const caption = op === "equalize" ? "Kurva Pemetaan Kumulatif LUT (0–255)" : "Kurva Pemetaan Intensitas (Input → Output)";
  return `
    <div class="kernel-block">
      <div class="kernel-block-title"><span>${caption}</span></div>
      <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="border:1px solid var(--line);border-radius:10px;background:var(--surface-2);display:block">
        <line x1="${x0}" y1="${y0}" x2="${x0}" y2="${y0 + ph}" stroke="#cbdcd1" stroke-width="1"/>
        <line x1="${x0}" y1="${y0 + ph}" x2="${x0 + pw}" y2="${y0 + ph}" stroke="#cbdcd1" stroke-width="1"/>
        <line x1="${diagStart.split(",")[0]}" y1="${diagStart.split(",")[1]}" x2="${diagEnd.split(",")[0]}" y2="${diagEnd.split(",")[1]}" stroke="#b6ccc0" stroke-width="1" stroke-dasharray="3 3"/>
        <polyline fill="none" stroke="#16a34a" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(" ")}"/>
        <text x="${x0 - 4}" y="${y0 + 7}" font-size="9.5" fill="#5f7667" text-anchor="end">255</text>
        <text x="${x0 - 4}" y="${y0 + ph}" font-size="9.5" fill="#5f7667" text-anchor="end">0</text>
        <text x="${x0}" y="${y0 + ph + 13}" font-size="9.5" fill="#5f7667">0</text>
        <text x="${x0 + pw / 2}" y="${y0 + ph + 13}" font-size="9.5" fill="#5f7667" text-anchor="middle">Input</text>
        <text x="${x0 + pw}" y="${y0 + ph + 13}" font-size="9.5" fill="#5f7667" text-anchor="end">255</text>
      </svg>
    </div>`;
}

function renderMatrix2D(matrix, label, opts = {}) {
  if (!matrix || !matrix.length) return "";
  const rows = matrix.length;
  const cols = matrix[0].length;
  const cy = (rows - 1) >> 1;
  const cx = (cols - 1) >> 1;
  const isWindow = opts.kind === "window";
  const isTransform = opts.kind === "transform";
  const divisor = opts.divisor && opts.divisor > 1 ? opts.divisor : 0;

  let maxAbs = 1;
  let weightSum = 0;
  let allNumeric = true;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const val = matrix[r][c];
      if (typeof val === "number") {
        const av = val < 0 ? -val : val;
        if (av > maxAbs) maxAbs = av;
        weightSum += val;
      } else {
        allNumeric = false;
      }
    }
  }

  const cellsHtml = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const val = matrix[r][c];
      const isCenter = !isTransform && r === cy && c === cx;
      const classes = ["kernel-cell"];
      let styleAttr = "";
      let subLabel = "";

      if (isWindow) {
        classes.push("win");
        if (isCenter) {
          classes.push("center");
          subLabel = "<small>pusat</small>";
        }
      } else if (typeof val === "number") {
        if (val === 0) {
          classes.push("zero");
        } else if (val > 0) {
          classes.push("pos");
          styleAttr = ` style="--w:${(val / maxAbs).toFixed(2)}"`;
        } else {
          classes.push("neg");
          styleAttr = ` style="--w:${((-val) / maxAbs).toFixed(2)}"`;
        }
        if (isCenter) classes.push("center");
        const dy = r - cy, dx = c - cx;
        if (!isTransform && rows <= 5) {
          subLabel = isCenter ? "<small>(0,0)</small>" : `<small>(${dx > 0 ? "+" + dx : dx},${dy > 0 ? "+" + dy : dy})</small>`;
        }
      }

      const displayVal = typeof val === "number" && val > 0 && opts.showPlus ? `+${val}` : escapeHtml(val);
      cellsHtml.push(`<div class="${classes.join(" ")}"${styleAttr}><span>${displayVal}</span>${subLabel}</div>`);
    }
  }

  const fracHtml = divisor
    ? `<span class="kernel-frac" title="Faktor normalisasi pembagi ${divisor}"><span class="num">1</span><span class="den">${divisor}</span></span><span class="kernel-op-sym">×</span>`
    : "";

  const sumNote = allNumeric && !isTransform
    ? `<span>∑ bobot = ${divisor ? `${weightSum}/${divisor} (${(weightSum / divisor).toFixed(0)})` : weightSum}</span>`
    : "";

  return `
    <div class="kernel-block">
      <div class="kernel-block-title"><span>${escapeHtml(label)}</span>${sumNote}</div>
      <div class="kernel-eq-wrap">
        ${fracHtml}
        <div class="kernel-bracket">
          <div class="kernel-grid" style="--cols:${cols}">${cellsHtml.join("")}</div>
        </div>
      </div>
    </div>`;
}

function renderVector1D(vec, title, divisorText) {
  if (!vec || !vec.length) return "";
  let maxVal = 1;
  for (let i = 0; i < vec.length; i++) if (vec[i] > maxVal) maxVal = vec[i];
  const mid = (vec.length - 1) >> 1;

  const bars = vec.map((v, idx) => {
    const pct = Math.max(8, Math.round((v / maxVal) * 100));
    const offset = idx - mid;
    const isCenter = idx === mid;
    const shortVal = v >= 10000 ? `${(v / 1000).toFixed(0)}k` : String(v);
    return `
      <div class="vec-bar-item${isCenter ? " center" : ""}" title="Indeks ${offset >= 0 ? "+" + offset : offset}: bobot = ${v.toLocaleString("id-ID")}">
        <span class="vec-val">${shortVal}</span>
        <div class="vec-bar-track"><div class="vec-bar-fill" style="height:${pct}%"></div></div>
        <span class="vec-idx">${offset > 0 ? "+" + offset : offset}</span>
      </div>`;
  }).join("");

  return `
    <div class="kernel-vec-wrap">
      <div class="kernel-block-title">
        <span>${escapeHtml(title)}</span>
        ${divisorText ? `<span>Pembagi 1D = ${escapeHtml(divisorText)}</span>` : ""}
      </div>
      <div class="kernel-vec-scroll">${bars}</div>
    </div>`;
}

function renderKernel(details) {
  if (!ui.kernelMatrix) return;

  if (!details) {
    ui.kernelTitle.textContent = "Pilih filter atau penyesuaian untuk melihat visualisasi matriks & rumus";
    if (ui.kernelBadges) ui.kernelBadges.innerHTML = "";
    if (ui.kernelFormulaWrap) ui.kernelFormulaWrap.hidden = true;
    if (ui.kernelSteps) ui.kernelSteps.hidden = true;
    ui.kernelMatrix.innerHTML = '<div class="kernel-empty">Unggah gambar atau nyalakan kamera, lalu pilih alat pengolahan untuk melihat struktur kernel dan alur perhitungannya.</div>';
    if (ui.algorithmInfo) ui.algorithmInfo.textContent = "Pilih operasi untuk melihat informasi proses dan parameter yang digunakan.";
    return;
  }

  // Judul & Badge Kategori
  ui.kernelTitle.textContent = `${details.name || "Operasi"} · ${details.category || details.kernel || "Per piksel"}`;
  if (ui.kernelBadges) {
    const badges = [];
    if (details.kernel) badges.push(`<span class="k-badge accent">${escapeHtml(details.kernel)}</span>`);
    if (details.active_param) badges.push(`<span class="k-badge">${escapeHtml(details.active_param)}</span>`);
    ui.kernelBadges.innerHTML = badges.join("");
  }

  // Bar Rumus Aktif
  if (ui.kernelFormulaWrap && ui.kernelFormula) {
    if (details.formula) {
      ui.kernelFormula.textContent = details.formula;
      ui.kernelFormulaWrap.hidden = false;
    } else {
      ui.kernelFormulaWrap.hidden = true;
    }
  }

  // Area Visualisasi Utama berdasarkan jenis operasi
  const blocks = [];
  const op = details.op || "";

  if (details.matrix) {
    blocks.push(renderMatrix2D(details.matrix, details.matrix_label || (details.matrix_y ? "Sobel X (Gx)" : "Matriks Kernel"), {
      kind: details.kind,
      divisor: details.divisor,
      showPlus: Boolean(details.matrix_y),
    }));
  }
  if (details.matrix_y) {
    blocks.push(renderMatrix2D(details.matrix_y, details.matrix_y_label || "Sobel Y (Gy)", {
      kind: details.kind,
      showPlus: true,
    }));
  }
  if (details.kind === "separable_large" && details.kernel_1d) {
    blocks.push(renderVector1D(details.kernel_1d, "Profil Kernel Gaussian 1D Separabel (Segitiga Pascal Orde 20 · 21 Elemen)", details.divisor_1d));
  } else if (op === "blur" && details.kernel_1d) {
    blocks.push(renderVector1D(details.kernel_1d, "Vektor Separabel 1D [1, 4, 6, 4, 1]", "16 (16 × 16 = 256)"));
  }
  if (details.vector) {
    const pills = details.vector.map((item) => `
      <div class="rgb-pill ${escapeHtml(item.tone)}">
        <i class="rgb-dot"></i>
        <span>Kanal ${escapeHtml(item.label)} × <b>${escapeHtml(item.weight)}</b></span>
      </div>`).join('<span class="kernel-op-sym">+</span>');
    blocks.push(`
      <div class="kernel-block">
        <div class="kernel-block-title"><span>Kombinasi Linear Bobot Luminansi (Jumlah = 1,000)</span></div>
        <div class="rgb-weights">${pills}</div>
      </div>`);
  }
  if (["brightness", "contrast", "threshold", "negative", "equalize"].includes(op)) {
    blocks.push(buildTransferCurveSvg(op, details));
  }

  // Legenda warna untuk matriks konvolusi numerik
  let legendHtml = "";
  if (details.matrix && details.kind !== "window" && details.kind !== "transform" && details.matrix.length > 1) {
    legendHtml = `
      <div class="kernel-legend" style="width:100%">
        <span><i class="lg-center"></i> Piksel pusat (0,0)</span>
        <span><i class="lg-pos"></i> Bobot positif (+)</span>
        ${details.kind === "dual_convolution" || op === "sharpen" ? '<span><i class="lg-neg"></i> Bobot negatif (−)</span>' : ""}
        <span><i class="lg-zero"></i> Bobot nol (0)</span>
      </div>`;
  }

  ui.kernelMatrix.innerHTML = (blocks.join("") + legendHtml) || '<div class="kernel-empty">Tidak ada visualisasi matriks khusus.</div>';

  // Tahapan Algoritma (Step-by-step pills)
  if (ui.kernelSteps) {
    if (details.steps && details.steps.length) {
      ui.kernelSteps.innerHTML = details.steps
        .map((st, i) => `<span class="k-step"><b>${i + 1}</b><span>${escapeHtml(st)}</span></span>`)
        .join('<span class="k-step-arrow">→</span>');
      ui.kernelSteps.hidden = false;
    } else {
      ui.kernelSteps.hidden = true;
    }
  }

  if (ui.algorithmInfo) {
    ui.algorithmInfo.textContent = details.parameter || "Pilih operasi untuk melihat informasi proses dan parameter yang digunakan.";
  }
}
function updateBeforeAfter(value) {
  const v = Math.max(0, Math.min(100, value));
  // Sisi kiri (0..v%) menampilkan BEFORE (gambar asli), sisi kanan (v%..100%) menampilkan AFTER (hasil)
  if (ui.baBefore) ui.baBefore.style.clipPath = `inset(0 ${100 - v}% 0 0)`;
  if (ui.baDivider) ui.baDivider.style.left = `${v}%`;
  if (ui.baSlider && Number(ui.baSlider.value) !== Math.round(v)) ui.baSlider.value = String(Math.round(v));
  if (ui.baValue) ui.baValue.textContent = `${Math.round(v)}%`;
}
window.addEventListener("resize",()=>drawHistograms(lastHist,lastBeforeHist));

/* ---------- Kamera realtime ---------- */
// Variabel kamera:
//  stream = aliran video, rafId = id loop animasi,
//  lastFrame dan lastHistDraw = waktu terakhir untuk membatasi fps dan frekuensi histogram.
//  'work' = kanvas tak terlihat untuk mengecilkan frame sebelum diproses.
let stream = null, rafId = 0, lastFrame = 0, lastHistDraw = 0;
const work = document.createElement("canvas");
const workCtx = work.getContext("2d", { willReadFrequently: true });
// liveCtx = konteks gambar canvas Hasil, tempat frame hasil filter ditampilkan.
const liveCtx = ui.liveCanvas.getContext("2d");

/** Daftar operasi yang sedang aktif pada video: penyesuaian dulu, lalu filter sesuai urutan klik. */
function liveList() {
  const list = [];
  // Brightness dan Contrast ikut daftar hanya bila slider digeser dari nilai default.
  const b = Number(ADJUST.brightness.input.value), c = Number(ADJUST.contrast.input.value);
  if (b !== ADJUST.brightness.def) list.push({ op: "brightness", value: b });
  if (c !== ADJUST.contrast.def) list.push({ op: "contrast", value: c });
  // Lalu filter sesuai urutan klik pengguna (urutan memengaruhi hasil).
  // Threshold membawa nilai slider-nya sendiri.
  for (const op of state.liveOrder) {
    list.push({ op, value: op === "threshold" ? Number(ADJUST.threshold.input.value) : 0 });
  }
  return list;
}

// Loop utama kamera live; dipanggil browser setiap frame layar (requestAnimationFrame).
function liveTick(ts) {
  // Berhenti jika kamera sudah dimatikan.
  if (!state.live) return;
  // Jadwalkan frame berikutnya lebih dulu.
  rafId = requestAnimationFrame(liveTick);
  const v = ui.video;
  // Lewati bila video belum siap atau belum waktunya (batas sekitar 20 fps).
  if (!v.videoWidth || ts - lastFrame < LIVE_INTERVAL) return;
  lastFrame = ts;

  // Kecilkan frame ke lebar 480px (rasio dijaga) agar pemrosesan di JavaScript tetap ringan.
  const scale = Math.min(1, LIVE_WIDTH / v.videoWidth);
  const w = Math.round(v.videoWidth * scale), h = Math.round(v.videoHeight * scale);
  // Ubah ukuran kanvas hanya bila dimensi berubah.
  if (work.width !== w || work.height !== h) {
    work.width = w; work.height = h;
    ui.liveCanvas.width = w; ui.liveCanvas.height = h;
    ui.size.textContent = v.videoWidth + " × " + v.videoHeight + " px";
  }
  // Alur satu frame: gambar video ke kanvas kerja → ambil pikselnya → hitung histogram sebelum → terapkan filter (LiveFX) → tampilkan.
  workCtx.drawImage(v, 0, 0, w, h);
  const rawFrame = workCtx.getImageData(0, 0, w, h);
  const needHist = ts - lastHistDraw > 300;
  const beforeLiveHist = needHist ? LiveFX.histogram(rawFrame.data) : null;
  const out = LiveFX.run(rawFrame, liveList());
  liveCtx.putImageData(out, 0, 0);

  // Histogram sebelum & sesudah dihitung realtime setiap 300 ms.
  if (needHist) {
    lastHistDraw = ts;
    drawHistograms(LiveFX.histogram(out.data), beforeLiveHist);
  }
}

// Menyalakan kamera: cek dukungan browser → minta izin → pasang aliran ke <video> → mulai loop live.
async function startCamera() {
  if (state.live) return;
  // getUserMedia hanya tersedia di localhost atau HTTPS.
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast("Kamera tidak tersedia. Gunakan localhost atau HTTPS.");
    return;
  }
  try {
    // Pilih kamera belakang bila ada (ideal), lebar ideal 1920, tanpa audio.
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
      audio: false,
    });
  // Izin ditolak atau kamera tidak ada.
  } catch {
    toast("Kamera tidak dapat diakses. Periksa izin kamera pada browser.");
    return;
  }
  // Bersihkan timer dan pratinjau sisa mode gambar sebelum masuk mode live.
  clearTimeout(previewTimer);
  clearPreview();
  ui.video.srcObject = stream;
  try { await ui.video.play(); } catch { /* autoplay sudah diatur pada elemen */ }
  // Masuk mode live: kosongkan filter lama dan kembalikan slider ke nilai default.
  state.live = true;
  state.liveOrder = [];
  resetSliders();
  render();
  rafId = requestAnimationFrame(liveTick);
}

// Mematikan kamera: hentikan loop dan semua track (lampu kamera padam), lalu kembali ke mode non-live.
function stopCamera() {
  if (!state.live) return;
  state.live = false;
  cancelAnimationFrame(rafId);
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  ui.video.srcObject = null;
  state.liveOrder = [];
  resetSliders();
  render();
}

// Ambil foto: frame resolusi penuh disimpan, kamera dimatikan, lalu filter yang sedang aktif
// di video diterapkan ulang dengan OpenCV agar hasil akhir berkualitas tinggi.
async function capturePhoto() {
  const v = ui.video;
  if (!state.live || !v.videoWidth || state.busy) return;
  const list = liveList(); // filter yang sedang terlihat pada video
  // Gambar frame video pada resolusi asli kamera ke kanvas sementara,
  // lalu simpan sebagai JPEG kualitas 92%.
  const canvas = document.createElement("canvas");
  canvas.width = v.videoWidth; canvas.height = v.videoHeight;
  canvas.getContext("2d").drawImage(v, 0, 0);
  const photo = canvas.toDataURL("image/jpeg", 0.92);
  // Urutan penting: matikan kamera → muat foto sebagai sumber baru → terapkan rantai filter di server.
  stopCamera();
  await loadSource(photo);
  await applyChain(list); // terapkan ulang filter yang sama dengan OpenCV pada foto resolusi penuh
}

/* ---------- Memuat gambar ---------- */
// Menyiapkan gambar sebelum dikirim ke server: sisi terpanjang diperkecil ke MAX_SIDE
// (tidak pernah diperbesar), lalu dikembalikan sebagai JPEG data URL.
// Mengembalikan Promise berisi {url, w, h}.
function fitImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      // scale paling besar 1, jadi gambar hanya dikecilkan, tidak diperbesar.
      const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // latar putih untuk PNG transparan
      ctx.drawImage(img, 0, 0, w, h);
      resolve({ url: canvas.toDataURL("image/jpeg", 0.92), w, h });
    };
    img.onerror = () => reject(new Error("Gambar tidak dapat dibaca."));
    img.src = src;
  });
}

// Memuat gambar sebagai sumber baru: reset riwayat → tampilkan →
// minta histogram awal ke server lewat operasi 'original'.
function loadSource(src) {
  return fitImage(src).then(async ({ url, w, h }) => {
    clearPreview();
    resetSliders();
    autoSelectHistMode("original");
    // Langkah pertama riwayat ("Asli"); histogramnya diisi setelah server membalas.
    const first = { image: url, hist: null, statistics: null, details: clientOperationDetails("original", 0), label: "Asli", path: ["Asli"], filter: null };
    state.steps = [first];
    state.size = { w, h };
    render();
    const data = await api("original", 0, url);
    first.hist = data.histogram;
    first.statistics = data.statistics;
    first.details = data.details;
    // Pastikan gambar belum diganti dan kamera belum menyala saat respons tiba, baru render ulang.
    if (state.steps[0] === first && !state.live) render();
  }).catch((err) => {
    toast(err.message || "Gambar tidak dapat dibaca.");
  });
}

// Membaca File (dari unggah, seret, atau tempel) menjadi data URL.
// Kamera dimatikan dulu agar tidak bentrok.
function readFile(file) {
  if (!file || !file.type.startsWith("image/")) { toast("File harus berupa gambar."); return; }
  const reader = new FileReader();
  reader.onload = () => { stopCamera(); loadSource(reader.result); };
  reader.onerror = () => toast("File tidak dapat dibaca.");
  reader.readAsDataURL(file);
}

/* ---------- Operasi (mode gambar) ---------- */
// Mengembalikan semua slider ke nilai default (kecuali 'except', yaitu slider yang sedang digeser).
function resetSliders(except) {
  for (const [op, cfg] of Object.entries(ADJUST)) {
    if (op === except) continue;
    cfg.input.value = cfg.def;
    cfg.out.textContent = cfg.fmt(cfg.def);
  }
}

// Membuang pratinjau. Menaikkan token membuat respons pratinjau yang masih dalam perjalanan diabaikan.
function clearPreview() {
  state.token++; // abaikan respons pratinjau yang masih berjalan
  state.preview = null;
}

// Langkah terakhir yang BELUM memakai filter. Menjadi dasar saat memilih filter baru,
// sehingga filter lama (dan penyesuaian yang dibuat di atasnya) tidak ikut ditumpuk.
// Langkah pertama ("Asli") tidak pernah berfilter, jadi hasilnya selalu ada.
function lastUnfiltered() {
  for (let i = state.steps.length - 1; i >= 0; i--) {
    if (!state.steps[i].filter) return state.steps[i];
  }
}

// Membuat catatan riwayat untuk hasil satu operasi, di atas langkah dasar `base`.
// Filter menjadi filter aktif; penyesuaian mewarisi filter aktif dari dasarnya.
function makeStep(op, value, image, hist, statistics, details, base) {
  const label = labelFor(op, value);
  return { image, hist, statistics, details, label, path: [...base.path, label], filter: FILTERS.has(op) ? op : base.filter };
}

// Mematikan filter aktif: kembali ke gambar tanpa filter terakhir (tanpa memanggil server).
// Dicatat sebagai langkah baru sehingga tetap bisa diurungkan.
function removeFilter() {
  if (state.busy) return;
  clearTimeout(previewTimer);
  clearPreview();
  const base = lastUnfiltered();
  autoSelectHistMode(base.details?.hist_mode === "gray" ? "grayscale" : "original");
  state.steps.push({ ...base, label: "Tanpa filter" });
  resetSliders();
  render();
}

/**
 * Terapkan beberapa operasi berurutan (perhitungan manual di server).
 * Penyesuaian memakai hasil terakhir; filter memakai gambar tanpa filter terakhir (tidak ditumpuk).
 */
async function applyChain(list) {
  // Berhenti bila tidak ada operasi, belum ada gambar, atau masih sibuk (mencegah proses ganda).
  if (!list.length || !state.steps.length || state.busy) return;
  clearPreview();
  // busy = true selama rantai operasi berjalan.
  state.busy = true;
  try {
    // Penyesuaian memakai hasil terakhir sebagai input; filter memakai gambar tanpa filter terakhir.
    // Hasilnya dicatat sebagai langkah riwayat baru.
    for (const { op, value } of list) {
      const base = FILTERS.has(op) ? lastUnfiltered() : current();
      const data = await api(op, value, base.image);
      autoSelectHistMode(op);
      state.steps.push(makeStep(op, value, data.image, data.histogram, data.statistics, data.details, base));
    }
  } catch (err) {
    toast(err.message);
  } finally {
    state.busy = false;
    resetSliders();
    render();
  }
}

// Slider → pratinjau: debounce 180 ms agar server tidak dibanjiri request selama slider digeser.
let previewTimer;
function schedulePreview(op) {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => runPreview(op), 180);
}

// Menjalankan pratinjau satu slider. Token membandingkan apakah respons ini masih yang terbaru;
// jika bukan, respons dibuang.
async function runPreview(op) {
  if (!state.steps.length || state.live) return;
  const value = Number(ADJUST[op].input.value);
  const token = ++state.token;
  try {
    const data = await api(op, value, current().image);
    if (token !== state.token) return;
    autoSelectHistMode(op);
    state.preview = { op, value, image: data.image, hist: data.histogram, statistics: data.statistics, details: data.details };
    render();
  } catch (err) {
    if (token === state.token) toast(err.message);
  }
}

// Menyimpan pratinjau menjadi langkah riwayat resmi (tombol "Terapkan").
function commitPreview(op) {
  const p = state.preview;
  if (!p || p.op !== op) return;
  state.steps.push(makeStep(op, p.value, p.image, p.hist, p.statistics, p.details, current()));
  clearPreview();
  resetSliders();
  render();
}

// Klik chip filter. Filter tidak ditumpuk: hanya satu filter aktif pada satu waktu.
//  - Mode live  : filter baru menggantikan filter lama; klik filter yang sama mematikannya.
//                 (Threshold adalah penyesuaian, jadi tidak ikut tergantikan.)
//  - Mode gambar: filter baru diterapkan pada gambar tanpa filter (lewat server) dan menggantikan filter lama;
//                 klik filter yang sedang aktif mematikannya.
function onFilter(op) {
  if (state.live) {
    const wasOn = state.liveOrder.includes(op);
    state.liveOrder = state.liveOrder.filter((o) => o === "threshold"); // buang filter lama
    if (!wasOn) {
      state.liveOrder.push(op);
      autoSelectHistMode(op);
    } else {
      autoSelectHistMode(state.liveOrder.includes("threshold") ? "threshold" : "original");
    }
    render();
    return;
  }
  if (!state.steps.length) { needSource(); return; }
  resetSliders();
  if (current().filter === op) removeFilter();
  else applyChain([{ op, value: 0 }]);
}

// Klik tombol di bawah slider. Mode live (hanya Threshold): toggle. Mode gambar: simpan pratinjau.
function onApply(op) {
  if (state.live) { // hanya threshold: aktif/nonaktif
    const i = state.liveOrder.indexOf(op);
    i >= 0 ? state.liveOrder.splice(i, 1) : state.liveOrder.push(op);
    const activeOp = state.liveOrder[state.liveOrder.length - 1] || "original";
    autoSelectHistMode(activeOp);
    render();
    return;
  }
  commitPreview(op);
}

// Urungkan: buang langkah terakhir (langkah "Asli" tidak pernah dibuang).
function undo() {
  if (state.live || state.steps.length < 2) return;
  clearTimeout(previewTimer);
  clearPreview();
  resetSliders();
  state.steps.pop();
  const top = current();
  autoSelectHistMode(top.details?.hist_mode === "gray" ? "grayscale" : "original");
  render();
}

// Reset: kembali ke langkah pertama saja (gambar asli).
function resetAll() {
  if (state.live || state.steps.length < 2) return;
  clearTimeout(previewTimer);
  clearPreview();
  resetSliders();
  state.steps = [state.steps[0]];
  autoSelectHistMode("original");
  render();
}

/* ---------- Unduh ---------- */
// Mengubah data URL (JPEG atau PNG) menjadi Blob PNG lewat kanvas, agar file unduhan selalu PNG.
function toPngBlob(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
      canvas.getContext("2d").drawImage(img, 0, 0);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Gagal menyiapkan file."))), "image/png");
    };
    img.onerror = () => reject(new Error("Gagal menyiapkan file."));
    img.src = src;
  });
}

// Unduh: membuat tautan <a download> sementara lalu mengkliknya otomatis.
// Yang diunduh adalah hasil yang sedang tampil (termasuk pratinjau slider).
async function download() {
  if (state.live || !state.steps.length) return;
  try {
    const blob = await toPngBlob(shown().image);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "docuscan_hasil.png";
    document.body.appendChild(a); a.click(); a.remove();
    // Lepas URL sementara dari memori setelah 1 detik.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    toast(err.message);
  }
}

/* ---------- Event ---------- */
// Penghubung event: tombol, input file, chip filter, dan slider.
const chooseFile = () => ui.fileInput.click();
const toggleCamera = () => (state.live ? stopCamera() : startCamera());

$("#openBtn").addEventListener("click", chooseFile);
$("#emptyOpen").addEventListener("click", chooseFile);
ui.cameraBtn.addEventListener("click", toggleCamera);
$("#emptyCamera").addEventListener("click", startCamera);
ui.stop.addEventListener("click", stopCamera);
ui.capture.addEventListener("click", capturePhoto);
ui.undo.addEventListener("click", undo);
ui.reset.addEventListener("click", resetAll);
ui.download.addEventListener("click", download);
ui.baSlider.addEventListener("input", () => updateBeforeAfter(Number(ui.baSlider.value)));

// Drag langsung pada area gambar Before–After
if (ui.baStage) {
  let baDragging = false;
  const updateFromPointer = (clientX) => {
    const rect = ui.baStage.getBoundingClientRect();
    if (!rect.width) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    updateBeforeAfter(pct);
  };
  ui.baStage.addEventListener("pointerdown", (e) => {
    if (!state.steps.length || state.live) return;
    baDragging = true;
    ui.baStage.setPointerCapture(e.pointerId);
    updateFromPointer(e.clientX);
  });
  ui.baStage.addEventListener("pointermove", (e) => {
    if (baDragging) updateFromPointer(e.clientX);
  });
  const stopBaDrag = () => { baDragging = false; };
  ui.baStage.addEventListener("pointerup", stopBaDrag);
  ui.baStage.addEventListener("pointercancel", stopBaDrag);
}

// Tombol pemilih mode perbandingan histogram utama (RGB / Grayscale) & toggle minimize
$$("[data-hist-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setHistMode(btn.dataset.histMode));
});
if (ui.histMoreDetails) {
  ui.histMoreDetails.addEventListener("toggle", () => {
    if (ui.histMoreDetails.open) drawHistograms(lastHist, lastBeforeHist);
  });
}

ui.fileInput.addEventListener("change", (e) => {
  readFile(e.target.files[0]);
  e.target.value = ""; // izinkan memilih file yang sama lagi
});

// Chip filter (data-op), tombol Terapkan (data-apply), dan slider (data-adjust).
$$("[data-op]").forEach((btn) => btn.addEventListener("click", () => onFilter(btn.dataset.op)));
$$("[data-apply]").forEach((btn) => btn.addEventListener("click", () => onApply(btn.dataset.apply)));
$$("[data-adjust]").forEach((input) => {
  const op = input.dataset.adjust;
  // Saat slider digeser: perbarui teks nilainya. Mode live langsung terbaca oleh loop kamera;
  // mode gambar memicu pratinjau dengan debounce.
  input.addEventListener("input", () => {
    const val = Number(input.value);
    ADJUST[op].out.textContent = ADJUST[op].fmt(val);
    if (state.live) {
      render(); // perbarui visualisasi rumus & kurva kernel secara langsung saat live
      return;
    }
    if (!state.steps.length) { needSource(); return; }
    resetSliders(op); // hanya satu pratinjau aktif pada satu waktu
    renderKernel(clientOperationDetails(op, val)); // umpan balik visualisasi kurva & rumus instan saat digeser
    schedulePreview(op);
  });
});

// Seret & lepas, tempel dari clipboard, pintasan keyboard
// Seret dan lepas: dragDepth menghitung masuk/keluar elemen anak agar overlay tidak berkedip.
// hasFiles memastikan yang diseret memang file.
let dragDepth = 0;
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
document.addEventListener("dragenter", (e) => { if (hasFiles(e)) { dragDepth++; document.body.classList.add("dragging"); } });
document.addEventListener("dragleave", (e) => { if (hasFiles(e) && --dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dragging"); } });
// preventDefault pada dragover diperlukan agar browser mengizinkan drop.
document.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
document.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  readFile(e.dataTransfer.files[0]);
});
// Tempel: ambil item gambar pertama dari clipboard (misalnya hasil screenshot).
document.addEventListener("paste", (e) => {
  const item = [...((e.clipboardData && e.clipboardData.items) || [])].find((i) => i.type.startsWith("image/"));
  if (item) readFile(item.getAsFile());
});
// Ctrl/Cmd + Z = Urungkan.
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
    e.preventDefault();
    undo();
  }
});
// Matikan kamera bila halaman ditutup.
window.addEventListener("beforeunload", () => { if (stream) stream.getTracks().forEach((t) => t.stop()); });

// Render awal saat halaman pertama kali dibuka.
render();
