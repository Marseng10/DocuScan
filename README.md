# DocuScan — Pure Manual Image Processing Edition

Aplikasi pengolahan citra dokumen berbasis Flask. Seluruh perhitungan fitur pengolahan citra, konvolusi matriks, pengurutan median, akar kuadrat gradien, histogram, hingga statistik dihitung **100% manual dari nol** tanpa fungsi filter/statistik bawaan library.

## Prinsip Perhitungan Manual
- **Flask**: hanya untuk web server dan routing HTTP.
- **Pillow**: hanya sebagai pembaca/penulis format berkas gambar (decoder input ke piksel RGB & encoder output ke PNG).
- **Tanpa fungsi library pada fitur**: tidak menggunakan OpenCV, NumPy, `ImageFilter`, `ImageOps`, `ImageEnhance`, `image.copy()`, `math.sqrt()`, `.sort()`, `reversed()`, maupun fungsi agregasi bawaan. Pengurutan menggunakan *Insertion Sort* manual dan akar kuadrat menggunakan iterasi *Newton-Raphson* manual, baik di backend (`app.py`) maupun di pratinjau kamera (`static/live.js`).

## Menjalankan di Windows
```bash
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
python app.py
```
Buka http://127.0.0.1:5000.

## Daftar Fitur & Algoritma Manual
| Fitur | Perhitungan Manual |
|---|---|
| Original | Penyalinan piksel `(R, G, B)` satu per satu secara manual |
| Grayscale | Luminansi `Y = 0.299R + 0.587G + 0.114B` |
| Negative | Pembalikan intensitas `C' = 255 - C` |
| Brightness | Penambahan `beta` per kanal dengan pembatasan manual `0..255` |
| Contrast | Peregangan intensitas `(C - 127.5) × faktor + 127.5` |
| Threshold | Binerisasi luminansi terhadap nilai ambang |
| Noise Reduction | Median Filter `5×5` dengan *Insertion Sort* manual 25 tetangga |
| Blur | Gaussian Blur `5×5` separabel dengan bobot binomial `[1, 4, 6, 4, 1]` |
| Sharpening | Konvolusi manual kernel `3×3` `[0, -1, 0; -1, 5, -1; 0, -1, 0]` |
| Edge Detection | Konvolusi Sobel X/Y `3×3` + akar kuadrat *Newton-Raphson* manual |
| Equalization | Frekuensi 256-bin, CDF kumulatif, dan LUT manual |
| Mirroring | Pembalikan koordinat horizontal `x' = lebar - 1 - x` dengan loop mundur |
| Sketch | Grayscale → Negatif → Gaussian `21×21` segitiga Pascal manual → *Color Dodge* |
| Histogram & Statistik | Akumulasi 256-bin serta `min`, `max`, `mean`, dan `stddev` manual |

Penjelasan rumus lengkap tersedia di `PANDUAN_ALGORITMA.md`.

## Fitur Antarmuka
- **Perbandingan Before–After Interaktif**: sisi kiri menampilkan *Before* (asli) dan sisi kanan menampilkan *After* (hasil) sesuai label dan pembatas geser.
- **Perbandingan Histogram Ringkas**: menampilkan **2 histogram utama** (*Sebelum* vs *Sesudah*) yang ingin dibandingkan (otomatis menyesuaikan mode RGB/Grayscale atau dapat diganti lewat tab), sedangkan seluruh histogram lengkap lainnya (mode sekunder serta kanal R, G, dan B terpisah) tetap tersedia dalam panel yang di-*minimize*.
- **Statistik Histogram & Visualisasi Matriks Kernel**: menampilkan perubahan nilai statistik dan matriks kernel yang sedang aktif.
