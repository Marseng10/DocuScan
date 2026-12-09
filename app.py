"""DocuScan: seluruh algoritma pengolahan citra dihitung manual murni dari nol.
Tidak ada fungsi filter/statistik bawaan maupun modul math yang dipakai dalam perhitungan fitur.
Pillow hanya dipakai untuk membaca/menulis berkas gambar (decoder/encoder PNG/JPEG).
"""
import base64
import io
from PIL import Image
from flask import Flask, jsonify, render_template, request

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024

def build_binomial_1d(order):
    """Bangun vektor koefisien segitiga Pascal (binomial) secara manual."""
    kernel_1d = [1]
    step = 0
    while step < order:
        nxt = [1]
        j = 0
        klen = len(kernel_1d)
        while j < klen - 1:
            nxt.append(kernel_1d[j] + kernel_1d[j + 1])
            j += 1
        nxt.append(1)
        kernel_1d = nxt
        step += 1
    return kernel_1d


SKETCH_KERNEL_1D = build_binomial_1d(20)

DETAILS = {
    "original": {
        "op": "original",
        "name": "Gambar Asli",
        "category": "Identitas (1×1)",
        "kernel": "Identitas 1 × 1",
        "formula": "P'(x, y) = P(x, y)",
        "matrix": [[1]],
        "matrix_label": "Kernel Identitas",
        "parameter": "Setiap piksel (R, G, B) disalin langsung tanpa perubahan intensitas.",
        "steps": ["Baca piksel P(x, y)", "Salin (R, G, B) ke matriks keluaran"],
        "hist_mode": "rgb",
    },
    "grayscale": {
        "op": "grayscale",
        "name": "Grayscale (Luminansi BT.601)",
        "category": "Transformasi Titik (1×3)",
        "kernel": "Vektor Bobot RGB",
        "formula": "Y = clamp(0,299·R + 0,587·G + 0,114·B)",
        "vector": [
            {"label": "R", "weight": "0,299", "tone": "r"},
            {"label": "G", "weight": "0,587", "tone": "g"},
            {"label": "B", "weight": "0,114", "tone": "b"},
        ],
        "parameter": "Menggabungkan tiga kanal warna sesuai sensitivitas mata manusia terhadap hijau, merah, dan biru.",
        "steps": ["Kalikan R×0,299 + G×0,587 + B×0,114", "Bulatkan & batasi ke 0..255", "Salin (Y, Y, Y) ke RGB"],
        "hist_mode": "gray",
    },
    "brightness": {
        "op": "brightness",
        "name": "Brightness (Kecerahan)",
        "category": "Operasi Titik Per Piksel",
        "kernel": "Offset Skalar (+β)",
        "formula": "C'(x, y) = clamp(C(x, y) + β)",
        "parameter": "Menggeser seluruh intensitas kanal R, G, dan B sebesar nilai β (-100 sampai +100).",
        "steps": ["Ambil nilai R, G, B pada (x, y)", "Tambahkan konstanta β ke tiap kanal", "Clamp hasil ke rentang 0..255"],
        "hist_mode": "rgb",
    },
    "contrast": {
        "op": "contrast",
        "name": "Contrast (Peregangan Kontras)",
        "category": "Operasi Titik Per Piksel",
        "kernel": "Pengali Titik Tengah 127,5",
        "formula": "C'(x, y) = clamp((C(x, y) − 127,5) × α + 127,5)",
        "parameter": "Meregangkan atau merapatkan jarak intensitas terhadap titik tengah 127,5 dengan faktor α = nilai / 100.",
        "steps": ["Hitung jarak piksel dari 127,5", "Kalikan jarak dengan faktor α", "Kembalikan +127,5 lalu clamp 0..255"],
        "hist_mode": "rgb",
    },
    "threshold": {
        "op": "threshold",
        "name": "Threshold (Binerisasi)",
        "category": "Segmentasi Titik",
        "kernel": "Fungsi Langkah (Step T)",
        "formula": "B(x, y) = 255 jika Y(x, y) > T, selain itu 0",
        "parameter": "Memisahkan latar dan objek dokumen menjadi hitam-putih murni berdasarkan nilai ambang T.",
        "steps": ["Hitung luminansi Y = 0,299R + 0,587G + 0,114B", "Bandingkan Y terhadap ambang T", "Set piksel ke 255 (putih) atau 0 (hitam)"],
        "hist_mode": "gray",
    },
    "noise": {
        "op": "noise",
        "name": "Noise Reduction (Median Filter)",
        "category": "Filter Non-Linear (Order-Statistic)",
        "kernel": "Jendela Tetangga 5 × 5",
        "kind": "window",
        "formula": "C'(x, y) = Median(W₅ₓ₅)[indeks ke-12]",
        "matrix": [
            ["p₀", "p₁", "p₂", "p₃", "p₄"],
            ["p₅", "p₆", "p₇", "p₈", "p₉"],
            ["p₁₀", "p₁₁", "p₁₂★", "p₁₃", "p₁₄"],
            ["p₁₅", "p₁₆", "p₁₇", "p₁₈", "p₁₉"],
            ["p₂₀", "p₂₁", "p₂₂", "p₂₃", "p₂₄"],
        ],
        "matrix_label": "Jendela Sampel 5 × 5 (25 Tetangga)",
        "parameter": "Bukan perkalian bobot konvolusi: 25 piksel tetangga per kanal diurutkan dengan Insertion Sort manual lalu diambil nilai tengahnya (urutan ke-13 / indeks 12).",
        "steps": ["Kumpulkan 25 piksel tetangga 5×5 per kanal", "Urutkan menaik dengan Insertion Sort manual", "Ambil elemen tengah (indeks 12) sebagai piksel baru"],
        "hist_mode": "rgb",
    },
    "blur": {
        "op": "blur",
        "name": "Gaussian Blur",
        "category": "Konvolusi Spasial Low-Pass",
        "kernel": "Gaussian 5 × 5 (÷ 256)",
        "kind": "convolution",
        "divisor": 256,
        "kernel_1d": [1, 4, 6, 4, 1],
        "formula": "G(x, y) = (1 / 256) × ∑∑ I(x+i, y+j) · K(i, j)",
        "matrix": [
            [1, 4, 6, 4, 1],
            [4, 16, 24, 16, 4],
            [6, 24, 36, 24, 6],
            [4, 16, 24, 16, 4],
            [1, 4, 6, 4, 1],
        ],
        "matrix_label": "Matriks Gaussian 5 × 5",
        "parameter": "Dibangun dari outer-product vektor binomial [1, 4, 6, 4, 1]ᵀ × [1, 4, 6, 4, 1] dengan jumlah bobot 256 (piksel pusat berbobot paling besar = 36/256).",
        "steps": ["Konvolusi horizontal 1D dengan [1, 4, 6, 4, 1] ÷ 16", "Konvolusi vertikal 1D dengan [1, 4, 6, 4, 1] ÷ 16", "Clamp hasil tiap kanal RGB ke 0..255"],
        "hist_mode": "rgb",
    },
    "sketch": {
        "op": "sketch",
        "name": "Pencil Sketch",
        "category": "Pipeline Multi-Tahap + Konvolusi 21×21",
        "kernel": "Gaussian Separabel 21 × 21",
        "kind": "separable_large",
        "kernel_1d": SKETCH_KERNEL_1D,
        "divisor_1d": "1.048.576 (2²⁰)",
        "formula": "S(x, y) = clamp( Y(x, y) × 255 / (255 − Blur₂₁ₓ₂₁(255 − Y)) )",
        "parameter": "Menggunakan vektor Gaussian binomial orde-20 sepanjang 21 elemen (jumlah bobot 1D = 2²⁰, setara matriks 21×21 berjumlah 2⁴⁰) yang dipadukan dengan Color Dodge.",
        "steps": ["Ubah citra ke Grayscale (Y)", "Inversi menjadi Negatif (255 − Y)", "Konvolusi Gaussian separabel 21×21", "Color Dodge: Y × 255 ÷ (255 − hasil blur)"],
        "hist_mode": "gray",
    },
    "negative": {
        "op": "negative",
        "name": "Negative (Inversi Citra)",
        "category": "Operasi Titik Per Kanal",
        "kernel": "Inversi Linear",
        "formula": "C'(x, y) = 255 − C(x, y)",
        "parameter": "Membalik distribusi terang-gelap pada masing-masing kanal R, G, dan B secara simetris.",
        "steps": ["Baca nilai R, G, B pada (x, y)", "Hitung 255 − R, 255 − G, 255 − B"],
        "hist_mode": "rgb",
    },
    "mirroring": {
        "op": "mirroring",
        "name": "Mirroring (Pencerminan Horizontal)",
        "category": "Transformasi Geometri 2D",
        "kernel": "Matriks Refleksi Horizontal",
        "kind": "transform",
        "formula": "P'(x, y) = P(lebar − 1 − x, y)",
        "matrix": [[-1, 0, "W−1"], [0, 1, 0], [0, 0, 1]],
        "matrix_label": "Matriks Transformasi Koordinat [x', y', 1]ᵀ",
        "parameter": "Membalik urutan koordinat horizontal x menggunakan perulangan indeks mundur tanpa mengubah intensitas piksel.",
        "steps": ["Iterasi baris y dari 0 sampai tinggi−1", "Salin piksel dari kolom lebar−1−x ke kolom x"],
        "hist_mode": "rgb",
    },
    "edge": {
        "op": "edge",
        "name": "Edge Detection (Operator Sobel)",
        "category": "Konvolusi Gradien Orde Pertama",
        "kernel": "Sobel Gx & Gy 3 × 3",
        "kind": "dual_convolution",
        "formula": "M(x, y) = clamp( √(Gx² + Gy²) / 4 )",
        "matrix": [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]],
        "matrix_label": "Kernel Sobel Horizontal (Gx)",
        "matrix_y": [[-1, -2, -1], [0, 0, 0], [1, 2, 1]],
        "matrix_y_label": "Kernel Sobel Vertikal (Gy)",
        "parameter": "Menghitung turunan intensitas arah horizontal (Gx) dan vertikal (Gy) secara bertanda, lalu menggabungkan magnitudenya dengan akar kuadrat Newton-Raphson manual.",
        "steps": ["Konversi ke Grayscale", "Konvolusi bertanda dengan Sobel X (Gx) dan Sobel Y (Gy)", "Hitung √(Gx² + Gy²) ÷ 4 dengan Newton-Raphson manual"],
        "hist_mode": "gray",
    },
    "equalize": {
        "op": "equalize",
        "name": "Histogram Equalization",
        "category": "Pemetaan Kumulatif Global (LUT)",
        "kernel": "Tabel Pemetaan CDF 256-Bin",
        "formula": "LUT[v] = clamp( (CDF[v] − CDF_min) × 255 / (N − CDF_min) )",
        "parameter": "Meratakan sebaran kontras global dengan memetakan fungsi distribusi kumulatif (CDF) luminansi menjadi rentang penuh 0–255.",
        "steps": ["Hitung histogram 256-bin luminansi", "Akumulasi tabel CDF & cari CDF_min > 0", "Bentuk LUT[0..255] lalu skalakan RGB dengan Y_baru / Y_lama"],
        "hist_mode": "gray",
    },
    "sharpen": {
        "op": "sharpen",
        "name": "Sharpening (Laplacian High-Boost)",
        "category": "Konvolusi Spasial High-Pass",
        "kernel": "Kernel Sharpen 3 × 3",
        "kind": "convolution",
        "divisor": 1,
        "formula": "S(x, y) = clamp( 5·P(x,y) − P(x−1,y) − P(x+1,y) − P(x,y−1) − P(x,y+1) )",
        "matrix": [[0, -1, 0], [-1, 5, -1], [0, -1, 0]],
        "matrix_label": "Matriks Sharpening 3 × 3 (Jumlah Bobot = 1)",
        "parameter": "Memperkuat piksel pusat (+5) dan mengurangi empat tetangga ortogonal (-1) untuk mempertegas tepi huruf/dokumen sambil menjaga kecerahan rata-rata (jumlah bobot = 1).",
        "steps": ["Ambil piksel pusat & 4 tetangga atas/bawah/kiri/kanan", "Hitung 5×pusat − jumlah 4 tetangga per kanal RGB", "Clamp hasil konvolusi ke 0..255"],
        "hist_mode": "rgb",
    },
}


# ==================== FUNGSI MATEMATIKA & UTILITAS MANUAL ====================

def manual_round_int(v):
    """Pembulatan angka desimal ke bilangan bulat terdekat secara manual tanpa round()."""
    if v >= 0.0:
        return int(v + 0.5)
    return -int((-v) + 0.5)


def manual_round_2(v):
    """Pembulatan ke 2 angka di belakang koma secara manual."""
    return manual_round_int(v * 100.0) / 100.0


def clamp(v):
    """Batasi intensitas piksel ke rentang valid 0..255 secara manual tanpa min()/max()/round()."""
    iv = manual_round_int(v)
    if iv < 0:
        return 0
    if iv > 255:
        return 255
    return iv


def clamp_index(idx, high):
    """Batasi indeks koordinat ke rentang 0..high secara manual."""
    if idx < 0:
        return 0
    if idx > high:
        return high
    return idx


def manual_sqrt(n):
    """Hitung akar kuadrat menggunakan metode iterasi Newton-Raphson tanpa math.sqrt()."""
    if n <= 0.0:
        return 0.0
    x = float(n)
    # Tebakan awal kasar agar konvergensi cepat
    y = (x + 1.0) * 0.5
    for _ in range(20):
        if y == 0.0:
            return 0.0
        nxt = 0.5 * (y + x / y)
        diff = nxt - y
        if diff < 0.0:
            diff = -diff
        y = nxt
        if diff < 1e-9:
            break
    return y


def manual_insertion_sort(arr, length):
    """Urutkan list secara menaik menggunakan algoritma Insertion Sort manual tanpa .sort()."""
    i = 1
    while i < length:
        key = arr[i]
        j = i - 1
        while j >= 0 and arr[j] > key:
            arr[j + 1] = arr[j]
            j -= 1
        arr[j + 1] = key
        i += 1


# ==================== KONVERSI BERKAS GAMBAR <-> MATRIKS ====================

def decode_image(data_url):
    if not data_url or "," not in data_url:
        raise ValueError("Gambar tidak ditemukan.")
    try:
        raw = base64.b64decode(data_url.split(",", 1)[1], validate=True)
        # Pillow hanya sebagai pembaca format berkas (PNG/JPEG) ke buffer RGB mentah.
        return Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception as exc:
        raise ValueError("Format gambar tidak dapat dibaca.") from exc


def encode_image(image):
    buf = io.BytesIO()
    # Pillow hanya sebagai penulis format PNG untuk dikirim ke browser.
    image.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def to_matrix(image):
    """Salin piksel gambar menjadi matriks 2D berisi tuple (R, G, B)."""
    w, h = image.size
    px = image.load()
    matrix = []
    y = 0
    while y < h:
        row = []
        x = 0
        while x < w:
            r, g, b = px[x, y]
            row.append((int(r), int(g), int(b)))
            x += 1
        matrix.append(row)
        y += 1
    return matrix


def from_matrix(matrix):
    """Susun objek gambar RGB dari matriks 2D hasil perhitungan manual."""
    h = len(matrix)
    w = len(matrix[0])
    out = Image.new("RGB", (w, h))
    px = out.load()
    y = 0
    while y < h:
        row = matrix[y]
        x = 0
        while x < w:
            px[x, y] = row[x]
            x += 1
        y += 1
    return out


# ==================== PERHITUNGAN MANUAL FITUR & HISTOGRAM ====================

def copy_rgb_matrix(rgb):
    """FILTER ORIGINAL: salin setiap piksel (R, G, B) satu per satu secara manual tanpa image.copy()."""
    h = len(rgb)
    w = len(rgb[0])
    out = []
    for y in range(h):
        src_row = rgb[y]
        dst_row = []
        for x in range(w):
            p = src_row[x]
            dst_row.append((p[0], p[1], p[2]))
        out.append(dst_row)
    return out


def gray_matrix(rgb):
    """FILTER GRAYSCALE: hitung luminansi Y = 0.299R + 0.587G + 0.114B secara manual."""
    h = len(rgb)
    w = len(rgb[0])
    out = []
    for y in range(h):
        src_row = rgb[y]
        dst_row = []
        for x in range(w):
            p = src_row[x]
            lum = clamp(0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2])
            dst_row.append(lum)
        out.append(dst_row)
    return out


def histogram_from_matrix(rgb):
    """HISTOGRAM MANUAL: hitung distribusi 256 bin untuk kanal R, G, B, dan Grayscale."""
    bins_r = [0] * 256
    bins_g = [0] * 256
    bins_b = [0] * 256
    bins_gray = [0] * 256

    h = len(rgb)
    w = len(rgb[0])
    for y in range(h):
        row = rgb[y]
        for x in range(w):
            r, g, b = row[x]
            bins_r[r] += 1
            bins_g[g] += 1
            bins_b[b] += 1
            lum = clamp(0.299 * r + 0.587 * g + 0.114 * b)
            bins_gray[lum] += 1

    return {"r": bins_r, "g": bins_g, "b": bins_b, "gray": bins_gray}


def histogram_statistics(hist):
    """STATISTIK HISTOGRAM MANUAL: min, max, rata-rata, dan standar deviasi tanpa sum()/next()/math.sqrt()."""
    stats = {}
    for channel in ("r", "g", "b", "gray"):
        bins = hist[channel]
        total = 0
        weighted_sum = 0.0
        minimum = -1
        maximum = 0

        i = 0
        while i < 256:
            count = bins[i]
            if count > 0:
                if minimum == -1:
                    minimum = i
                maximum = i
                total += count
                weighted_sum += i * count
            i += 1

        if total == 0:
            stats[channel] = {"min": 0, "max": 0, "mean": 0, "stddev": 0}
            continue

        mean = weighted_sum / total
        var_acc = 0.0
        i = 0
        while i < 256:
            count = bins[i]
            if count > 0:
                diff = i - mean
                var_acc += (diff * diff) * count
            i += 1

        variance = var_acc / total
        stddev = manual_sqrt(variance)
        stats[channel] = {
            "min": minimum,
            "max": maximum,
            "mean": manual_round_2(mean),
            "stddev": manual_round_2(stddev),
        }
    return stats


def convolve_channel(src, kernel, divisor=1, offset=0):
    """OPERASI KONVOLUSI MANUAL 2D untuk satu kanal intensitas."""
    h = len(src)
    w = len(src[0])
    kh = len(kernel)
    kw = len(kernel[0])
    cy = kh // 2
    cx = kw // 2
    max_y = h - 1
    max_x = w - 1

    out = []
    for y in range(h):
        row_out = []
        for x in range(w):
            total = 0.0
            for ky in range(kh):
                yy = clamp_index(y + ky - cy, max_y)
                src_row = src[yy]
                k_row = kernel[ky]
                for kx in range(kw):
                    xx = clamp_index(x + kx - cx, max_x)
                    total += src_row[xx] * k_row[kx]
            row_out.append(clamp(total / divisor + offset))
        out.append(row_out)
    return out


def convolve_channel_signed(src, kernel):
    """KONVOLUSI MANUAL BERTANDA untuk Sobel (mempertahankan nilai negatif)."""
    h = len(src)
    w = len(src[0])
    kh = len(kernel)
    kw = len(kernel[0])
    cy = kh // 2
    cx = kw // 2
    max_y = h - 1
    max_x = w - 1

    out = []
    for y in range(h):
        row_out = []
        for x in range(w):
            total = 0.0
            for ky in range(kh):
                yy = clamp_index(y + ky - cy, max_y)
                src_row = src[yy]
                k_row = kernel[ky]
                for kx in range(kw):
                    xx = clamp_index(x + kx - cx, max_x)
                    total += src_row[xx] * k_row[kx]
            row_out.append(total)
        out.append(row_out)
    return out


def gaussian_blur_separable(src, kernel_1d):
    """GAUSSIAN BLUR MANUAL: konvolusi separabel (1D horizontal lalu 1D vertikal).

    Secara matematis identik dengan konvolusi kernel 2D outer-product (K = k^T * k),
    tetapi dihitung dua tahap manual tanpa fungsi library agar tetap cepat pada kernel besar (21x21).
    """
    h = len(src)
    w = len(src[0])
    klen = len(kernel_1d)
    radius = klen // 2
    max_y = h - 1
    max_x = w - 1

    k_sum = 0
    for weight in kernel_1d:
        k_sum += weight

    # Tahap 1: Konvolusi horizontal (menyimpan nilai float presisi penuh sebelum tahap vertikal)
    temp = []
    for y in range(h):
        src_row = src[y]
        tmp_row = []
        for x in range(w):
            acc = 0.0
            for k in range(klen):
                xx = clamp_index(x + k - radius, max_x)
                acc += src_row[xx] * kernel_1d[k]
            tmp_row.append(acc / k_sum)
        temp.append(tmp_row)

    # Tahap 2: Konvolusi vertikal lalu pembulatan & pembatasan 0..255
    out = []
    for y in range(h):
        out_row = []
        for x in range(w):
            acc = 0.0
            for k in range(klen):
                yy = clamp_index(y + k - radius, max_y)
                acc += temp[yy][x] * kernel_1d[k]
            out_row.append(clamp(acc / k_sum))
        out.append(out_row)
    return out


def median_filter(rgb, size=5):
    """MEDIAN FILTER MANUAL per kanal RGB menggunakan Insertion Sort manual."""
    h = len(rgb)
    w = len(rgb[0])
    radius = size // 2
    window_len = size * size
    mid = window_len // 2
    max_y = h - 1
    max_x = w - 1

    win_r = [0] * window_len
    win_g = [0] * window_len
    win_b = [0] * window_len

    out = []
    for y in range(h):
        row_out = []
        for x in range(w):
            idx = 0
            dy = -radius
            while dy <= radius:
                yy = clamp_index(y + dy, max_y)
                src_row = rgb[yy]
                dx = -radius
                while dx <= radius:
                    xx = clamp_index(x + dx, max_x)
                    p = src_row[xx]
                    win_r[idx] = p[0]
                    win_g[idx] = p[1]
                    win_b[idx] = p[2]
                    idx += 1
                    dx += 1
                dy += 1

            manual_insertion_sort(win_r, window_len)
            manual_insertion_sort(win_g, window_len)
            manual_insertion_sort(win_b, window_len)
            row_out.append((win_r[mid], win_g[mid], win_b[mid]))
        out.append(row_out)
    return out


def equalize_gray(src):
    """HISTOGRAM EQUALIZATION MANUAL dengan perhitungan frekuensi, CDF, dan LUT tanpa fungsi bawaan."""
    hist = [0] * 256
    h = len(src)
    w = len(src[0])
    total = 0

    for y in range(h):
        row = src[y]
        for x in range(w):
            hist[row[x]] += 1
            total += 1

    cdf = [0] * 256
    running = 0
    cdf_min = 0
    for i in range(256):
        running += hist[i]
        cdf[i] = running
        if cdf_min == 0 and running > 0:
            cdf_min = running

    denom = total - cdf_min
    if denom < 1:
        denom = 1

    lut = [0] * 256
    for i in range(256):
        lut[i] = clamp((cdf[i] - cdf_min) * 255.0 / denom)

    out = []
    for y in range(h):
        row = src[y]
        out_row = []
        for x in range(w):
            out_row.append(lut[row[x]])
        out.append(out_row)
    return out


def apply_operation_matrix(rgb, operation, value):
    """PUSAT PERHITUNGAN FILTER MANUAL PADA MATRIKS RGB.

    Seluruh cabang menghitung nilai piksel baru murni dengan loop, aritmetika dasar,
    pengurutan manual, akar Newton-Raphson manual, dan konvolusi matriks manual.
    """
    h = len(rgb)
    w = len(rgb[0])

    # 1. ORIGINAL: salin matriks piksel secara manual tanpa image.copy()
    if operation == "original":
        return copy_rgb_matrix(rgb)

    # 2. GRAYSCALE: luminansi Y = 0.299R + 0.587G + 0.114B
    if operation == "grayscale":
        g = gray_matrix(rgb)
        out = []
        for y in range(h):
            g_row = g[y]
            row_out = []
            for x in range(w):
                v = g_row[x]
                row_out.append((v, v, v))
            out.append(row_out)
        return out

    # 3. NEGATIVE: C' = 255 - C
    if operation == "negative":
        out = []
        for y in range(h):
            src_row = rgb[y]
            row_out = []
            for x in range(w):
                r, g, b = src_row[x]
                row_out.append((255 - r, 255 - g, 255 - b))
            out.append(row_out)
        return out

    # 4. BRIGHTNESS: C' = clamp(C + beta)
    if operation == "brightness":
        out = []
        for y in range(h):
            src_row = rgb[y]
            row_out = []
            for x in range(w):
                r, g, b = src_row[x]
                row_out.append((clamp(r + value), clamp(g + value), clamp(b + value)))
            out.append(row_out)
        return out

    # 5. CONTRAST: C' = clamp((C - 127.5) * faktor + 127.5)
    if operation == "contrast":
        factor = value / 100.0
        if factor < 0.1:
            factor = 0.1
        out = []
        for y in range(h):
            src_row = rgb[y]
            row_out = []
            for x in range(w):
                r, g, b = src_row[x]
                nr = clamp((r - 127.5) * factor + 127.5)
                ng = clamp((g - 127.5) * factor + 127.5)
                nb = clamp((b - 127.5) * factor + 127.5)
                row_out.append((nr, ng, nb))
            out.append(row_out)
        return out

    # 6. THRESHOLD: jika luminansi > ambang maka 255, selain itu 0
    if operation == "threshold":
        t = value
        if t < 0:
            t = 0
        elif t > 255:
            t = 255
        g = gray_matrix(rgb)
        out = []
        for y in range(h):
            g_row = g[y]
            row_out = []
            for x in range(w):
                v = 255 if g_row[x] > t else 0
                row_out.append((v, v, v))
            out.append(row_out)
        return out

    # 7. MIRRORING: balik indeks kolom x' = w - 1 - x dengan loop manual (tanpa reversed())
    if operation == "mirroring":
        out = []
        for y in range(h):
            src_row = rgb[y]
            row_out = []
            x = w - 1
            while x >= 0:
                p = src_row[x]
                row_out.append((p[0], p[1], p[2]))
                x -= 1
            out.append(row_out)
        return out

    # 8. NOISE REDUCTION (MEDIAN FILTER 5x5): pengurutan manual 25 tetangga per kanal
    if operation == "noise":
        return median_filter(rgb, 5)

    # 9. GAUSSIAN BLUR 5x5: bobot binomial [1, 4, 6, 4, 1] per kanal RGB
    if operation == "blur":
        kernel_1d = [1, 4, 6, 4, 1]
        channels = []
        for c in range(3):
            ch_src = []
            for y in range(h):
                src_row = rgb[y]
                ch_row = []
                for x in range(w):
                    ch_row.append(src_row[x][c])
                ch_src.append(ch_row)
            channels.append(gaussian_blur_separable(ch_src, kernel_1d))

        out = []
        for y in range(h):
            row_out = []
            for x in range(w):
                row_out.append((channels[0][y][x], channels[1][y][x], channels[2][y][x]))
            out.append(row_out)
        return out

    # 10. SHARPENING 3x3: konvolusi kernel [[0,-1,0],[-1,5,-1],[0,-1,0]]
    if operation == "sharpen":
        kernel = [[0, -1, 0], [-1, 5, -1], [0, -1, 0]]
        channels = []
        for c in range(3):
            ch_src = []
            for y in range(h):
                src_row = rgb[y]
                ch_row = []
                for x in range(w):
                    ch_row.append(src_row[x][c])
                ch_src.append(ch_row)
            channels.append(convolve_channel(ch_src, kernel, 1, 0))

        out = []
        for y in range(h):
            row_out = []
            for x in range(w):
                row_out.append((channels[0][y][x], channels[1][y][x], channels[2][y][x]))
            out.append(row_out)
        return out

    # 11. EDGE DETECTION (SOBEL 3x3): konvolusi bertanda + akar kuadrat Newton-Raphson manual
    if operation == "edge":
        g = gray_matrix(rgb)
        kx = [[-1, 0, 1], [-2, 0, 2], [-1, 0, 1]]
        ky = [[-1, -2, -1], [0, 0, 0], [1, 2, 1]]
        gx = convolve_channel_signed(g, kx)
        gy = convolve_channel_signed(g, ky)

        out = []
        for y in range(h):
            row_out = []
            gx_row = gx[y]
            gy_row = gy[y]
            for x in range(w):
                vx = gx_row[x]
                vy = gy_row[x]
                mag = manual_sqrt(vx * vx + vy * vy) / 4.0
                v = clamp(mag)
                row_out.append((v, v, v))
            out.append(row_out)
        return out

    # 12. HISTOGRAM EQUALIZATION: CDF & LUT luminansi, skala proporsional pada kanal RGB
    if operation == "equalize":
        g = gray_matrix(rgb)
        eq = equalize_gray(g)
        out = []
        for y in range(h):
            row_out = []
            for x in range(w):
                old_lum = g[y][x]
                if old_lum < 1:
                    old_lum = 1
                new_lum = eq[y][x]
                scale = new_lum / old_lum
                r, gc, b = rgb[y][x]
                row_out.append((clamp(r * scale), clamp(gc * scale), clamp(b * scale)))
            out.append(row_out)
        return out

    # 13. PENCIL SKETCH: grayscale -> negatif -> Gaussian 21x21 binomial -> color dodge
    if operation == "sketch":
        g = gray_matrix(rgb)
        inv = []
        for y in range(h):
            g_row = g[y]
            inv_row = []
            for x in range(w):
                inv_row.append(255 - g_row[x])
            inv.append(inv_row)

        # Bangun koefisien segitiga Pascal (binomial orde 20 -> 21 elemen) secara manual
        kernel_1d = [1]
        step = 0
        while step < 20:
            nxt = [1]
            j = 0
            klen = len(kernel_1d)
            while j < klen - 1:
                nxt.append(kernel_1d[j] + kernel_1d[j + 1])
                j += 1
            nxt.append(1)
            kernel_1d = nxt
            step += 1

        blurred = gaussian_blur_separable(inv, kernel_1d)
        out = []
        for y in range(h):
            row_out = []
            for x in range(w):
                den = 255 - blurred[y][x]
                if den <= 0:
                    v = 255
                else:
                    v = clamp((g[y][x] * 255.0) / den)
                row_out.append((v, v, v))
            out.append(row_out)
        return out

    raise ValueError("Operasi tidak dikenal.")


def build_operation_details(operation, value):
    """Susun metadata visualisasi kernel & rumus dinamis sesuai parameter aktif."""
    base = DETAILS.get(operation)
    if not base:
        return {}
    info = dict(base)
    if operation == "brightness":
        sign = "+" if value >= 0 else "−"
        abs_v = value if value >= 0 else -value
        info["active_param"] = f"β = {'+' if value > 0 else ''}{value}"
        info["formula"] = f"C'(x, y) = clamp(C(x, y) {sign} {abs_v})"
    elif operation == "contrast":
        factor = value / 100.0
        if factor < 0.1:
            factor = 0.1
        info["active_param"] = f"α = {manual_round_2(factor)} ({value}%)"
        info["formula"] = f"C'(x, y) = clamp((C(x, y) − 127,5) × {manual_round_2(factor)} + 127,5)"
    elif operation == "threshold":
        t = 0 if value < 0 else (255 if value > 255 else value)
        info["active_param"] = f"Ambang T = {t}"
        info["formula"] = f"B(x, y) = 255 jika Y(x, y) > {t}, selain itu 0"
    return info


@app.route("/")
def home():
    return render_template("index.html")


@app.route("/process", methods=["POST"])
def process():
    try:
        payload = request.get_json(force=True)
        operation = payload.get("operation", "original")
        value = int(payload.get("value", 0))
        source = decode_image(payload.get("image"))
        src_matrix = to_matrix(source)
        result_matrix = apply_operation_matrix(src_matrix, operation, value)
        result_hist = histogram_from_matrix(result_matrix)
        result_image = from_matrix(result_matrix)
        return jsonify({
            "image": encode_image(result_image),
            "histogram": result_hist,
            "statistics": histogram_statistics(result_hist),
            "details": build_operation_details(operation, value),
        })
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


if __name__ == "__main__":
    app.run(debug=True)
