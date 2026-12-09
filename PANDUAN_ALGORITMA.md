# Panduan Perhitungan Manual DocuScan

Dokumen ini menjelaskan cara setiap fitur dan filter dihitung di dalam kode `app.py` (backend) dan `static/live.js` (pratinjau kamera realtime).

> **Prinsip implementasi 100% manual:** Seluruh nilai piksel, pembulatan, pembatasan rentang (`clamp`), pengurutan (*Insertion Sort*), akar kuadrat (*Newton-Raphson*), konvolusi kernel, histogram, serta statistik histogram dihitung dari nol menggunakan loop dan operator aritmetika dasar (`+`, `-`, `*`, `/`, perbandingan). Tidak ada fungsi filter/statistik library maupun modul `math` yang digunakan dalam perhitungan fitur. Pillow hanya dipakai untuk membaca berkas gambar (decoder PNG/JPEG) ke piksel mentah dan menulis kembali hasil PNG (encoder).

## 1. Utilitas Matematika & Algoritma Dasar Manual

- `manual_round_int(v)`: membulatkan bilangan desimal ke bilangan bulat terdekat secara manual (`int(v + 0.5)` untuk nilai non-negatif, `-int((-v) + 0.5)` untuk nilai negatif) tanpa fungsi `round()`.
- `clamp(v)`: membatasi nilai intensitas hasil perhitungan ke rentang 8-bit `0..255` menggunakan percabangan `if` manual tanpa `min()`/`max()`.
- `manual_sqrt(n)`: menghitung akar kuadrat menggunakan **metode iterasi Newton-Raphson** (`y_baru = 0.5 × (y + n / y)`) tanpa `math.sqrt()` atau `Math.hypot()`.
- `manual_insertion_sort(arr, length)`: mengurutkan elemen jendela tetangga secara menaik menggunakan algoritma **Insertion Sort** manual tanpa `.sort()`.
- `to_matrix(image)` & `from_matrix(matrix)`: menyalin piksel RGB ke matriks 2D dan menyusun kembali matriks hasil perhitungan manual menjadi objek gambar.
- `convolve_channel(...)` & `convolve_channel_signed(...)`: menghitung perkalian bobot matriks kernel terhadap piksel tetangga secara manual dengan penanganan tepi *clamp-to-edge*.

## 2. Perhitungan Setiap Fitur

### Original
Setiap piksel `(R, G, B)` disalin satu per satu menggunakan perulangan baris dan kolom (`copy_rgb_matrix`) tanpa memanggil `image.copy()`.

### Grayscale
Menghitung luminansi BT.601 pada setiap piksel:

`Y = clamp(0.299 × R + 0.587 × G + 0.114 × B)`

Nilai `Y` disalin ke ketiga kanal `(Y, Y, Y)`.

### Negative
Membalik intensitas setiap kanal warna:

`R' = 255 - R`, `G' = 255 - G`, `B' = 255 - B`

### Brightness
Menambahkan parameter `beta` (`-100` s.d. `+100`) pada setiap kanal warna:

`C' = clamp(C + beta)`

### Contrast
Meregangkan atau merapatkan jarak intensitas terhadap titik tengah `127.5`:

`C' = clamp((C - 127.5) × faktor + 127.5)`

dengan `faktor = nilai_slider / 100` (dibatasi minimal `0.1`). Rumus pada `app.py` dan `static/live.js` identik.

### Threshold
Menghitung luminansi `Y` terlebih dahulu. Jika `Y > ambang`, piksel menjadi putih `(255, 255, 255)`; selain itu hitam `(0, 0, 0)`.

### Mirroring
Membalik urutan kolom pada setiap baris menggunakan indeks mundur manual dari `lebar - 1` hingga `0` (`x_baru = lebar - 1 - x`) tanpa fungsi `reversed()`.

### Noise Reduction — Median Filter 5×5
1. Mengambil 25 piksel tetangga (`5 × 5`) di sekitar koordinat `(x, y)` untuk masing-masing kanal R, G, dan B.
2. Mengurutkan ke-25 nilai tiap kanal menggunakan **Insertion Sort manual** (`manual_insertion_sort`).
3. Mengambil nilai tengah pada indeks ke-12.
4. Menyusun nilai median R, G, dan B menjadi piksel keluaran.

### Blur — Gaussian Blur 5×5
Menggunakan bobot binomial Gaussian `[1, 4, 6, 4, 1]` yang setara dengan matriks 2D:

```text
1   4   6   4   1
4  16  24  16   4
6  24  36  24   6
4  16  24  16   4
1   4   6   4   1
```

Dihitung dengan konvolusi separabel manual dua tahap (horizontal dibagi `16`, lalu vertikal dibagi `16`, total pembagi `256`) pada masing-masing kanal R, G, dan B.

### Sharpening 3×3
Konvolusi manual dengan matriks kernel `3 × 3`:

```text
 0  -1   0
-1   5  -1
 0  -1   0
```

Menonjolkan selisih intensitas piksel pusat terhadap keempat tetangga utamanya pada setiap kanal RGB.

### Edge Detection — Sobel 3×3
1. Mengubah gambar ke luminansi grayscale.
2. Menghitung konvolusi bertanda menggunakan dua matriks kernel Sobel:

```text
Sobel X             Sobel Y
-1  0  1            -1 -2 -1
-2  0  2             0  0  0
-1  0  1             1  2  1
```

3. Menghitung besar gradien menggunakan akar kuadrat Newton-Raphson manual:

`Magnitude = clamp(manual_sqrt(Gx² + Gy²) / 4)`

### Histogram Equalization
1. Menghitung frekuensi 256 tingkat intensitas luminansi secara manual.
2. Menghitung distribusi kumulatif (`CDF`) dan mencari nilai `CDF` minimum yang lebih dari nol dengan perulangan.
3. Membentuk tabel pemetaan (`LUT`) ke rentang `0..255`:
   `LUT[i] = clamp((CDF[i] - cdf_min) × 255 / (total_piksel - cdf_min))`
4. Menyesuaikan kanal R, G, dan B secara proporsional menggunakan rasio `Y_baru / max(1, Y_lama)`.

### Pencil Sketch
1. Menghitung grayscale `Y`.
2. Membentuk citra negatif `255 - Y`.
3. Membangun koefisien segitiga Pascal orde 20 (21 elemen) secara manual dengan perulangan, lalu menjalankan konvolusi Gaussian separabel `21 × 21`.
4. Menghitung *color dodge* manual:
   `hasil = 255` jika `255 - blur <= 0`, selain itu `clamp(Y × 255 / (255 - blur))`.

## 3. Histogram dan Statistik Manual

- **Histogram 256-bin**: dihitung dengan perulangan piksel demi piksel untuk kanal `R`, `G`, `B`, dan `Grayscale`.
- **Statistik Histogram** (`histogram_statistics`): seluruh nilai `min`, `max`, `mean` (rata-rata berbobot), `variance`, dan `stddev` (akar Newton-Raphson dari varians) dihitung menggunakan satu perulangan akumulator manual tanpa `sum()`, `min()`, `max()`, `next()`, atau `math.sqrt()`.
