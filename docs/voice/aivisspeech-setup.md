# Setup giọng AivisSpeech cho ngách tâm lý Nhật

Khán giả 50–70 tuổi. Thiết lập ngày 2026-11-28. Bộ preset nằm trong [aivisspeech-presets.json](aivisspeech-presets.json).

## 1. Engine

| Mục | Giá trị |
|---|---|
| Phần mềm | AivisSpeech Engine (bản đang chạy: 1.1.0-dev) |
| Địa chỉ | `http://127.0.0.1:10101`, đổi được bằng env `AIVISSPEECH_URL` hoặc ở Cài đặt → Giọng đọc → AivisSpeech |
| Nơi lưu model | `%APPDATA%\AivisSpeech-Engine\Models\<uuid>.aivmx` |

## 2. Model giọng đã cài

Cả ba model đều lấy từ AivisHub và dùng giấy phép **ACML 1.0**, cho phép kiếm tiền trên YouTube nếu có ghi credit.

| Model | UUID trên AivisHub | Kiểu giọng | Style dùng (id) | Dung lượng | Credit trong mô tả |
|---|---|---|---|---|---|
| 阿井田 茂 | `47e53151-a378-46f3-abee-ce13aa07feb1` | Nam trung niên, baritone ấm | ノーマル `1310138976`, Calm `1310138977` (còn Far, Heavy, Mid, Shout, Surprise) | ~251 MB | `AivisSpeech: 阿井田 茂` |
| fumifumi | `71e72188-2726-4739-9aa9-39567396fb2a` | Nam trưởng thành, điềm tĩnh | ノーマル `606865152` | ~270 MB | `AivisSpeech: fumifumi` |
| morioki | `baaae3c0-7b22-4605-8ba5-80c959b41a48` | Nữ người lớn, tự nhiên | ノーマル `497929760` | ~251 MB | `AivisSpeech: morioki` |

- **Credit:** app tự thêm dòng credit vào mô tả cho video đọc bằng preset AivisSpeech.
- **Model có sẵn, không dùng:** まお và コハク là model mặc định của engine. Cả hai là giọng nữ trẻ kiểu anime, không hợp khán giả 50–70 tuổi.
- **Model loại:**
  - Shinjou Tomoharu: giấy phép ACML-NC, không được dùng thương mại.
  - Các model giấy phép Custom.
  - ろてじん（長老ボイス）: hợp K11 nhưng chưa cài. Nếu cần thì cài theo mục 5; UUID của nó là `696c98a2-c0b7-4fe7-8cf2-c7e9b8a9bd82`.

## 3. Preset trong app

Các preset nằm ở Cài đặt → Giọng đọc → AivisSpeech, và hiện trong ô "Giọng đọc" của kênh Remake và tab Kịch bản.

| Preset | Style | speed | Ngữ điệu | Ngắt nghỉ | Âm lượng | Pitch | Ký tự/phút* |
|---|---|---|---|---|---|---|---|
| [K1·K7·K11] Nửa sau cuộc đời, trầm ấm | 阿井田 茂 Calm | 0.87 | 1.0 | 1.10 | 1.0 | 0 | ~322 |
| **[K2·K3·K6] Tâm lý chuẩn & tiền, nam trung niên** (mặc định) | 阿井田 茂 ノーマル | 0.91 | 1.05 | 1.00 | 1.0 | 0 | ~335 |
| [K4·K5·K2] Não bộ, nam điềm tĩnh giải thích | fumifumi | 0.99 | 1.0 | 1.00 | 1.0 | 0 | ~324 |
| [K8·K9·K10] Quan hệ & một mình, nữ trưởng thành | morioki | 1.03 | 1.0 | 1.05 | 1.0 | 0 | ~327 |
| [寝ながら聴く] Nghe trước khi ngủ, nữ chậm | morioki | 0.90 | 0.9 | 1.25 | 1.0 | 0 | ~292 |

\* Số ký tự/phút được đo trên một đoạn kịch bản tâm lý mẫu, với nhịp của pipeline ở ×1: tốc độ gốc ×0.92 và ngắt ở dấu phẩy ×1.5. Con số này chưa tính quãng nghỉ giữa câu (0.8–1.15 giây mỗi câu), nên video thật sẽ dài hơn một chút.

Tốc độ đo được của từng giọng ở speed 1, chưa qua pipeline:

| Giọng | Ký tự/phút |
|---|---|
| 阿井田 茂 | ~380 |
| fumifumi | ~367 |
| morioki | ~344 |

Các preset ở trên đã hạ tốc độ để đưa nhịp đọc về khoảng 320–335 ký tự/phút. Riêng preset 寝ながら聴く được để chậm hơn, khoảng 290.

### Luật khi chỉnh preset AivisSpeech
- **Âm lượng giữ 1.0.** AivisSpeech đã tự đẩy đỉnh tiếng lên 0 dBFS, mức to nhất trước khi méo, nên tăng âm lượng sẽ làm tiếng bị rè. Preset VOICEVOX khác: chúng để 1.05–1.16.
- **Pitch giữ 0.** Đổi cao độ làm giọng AivisSpeech kém đi.
- **"Ngữ điệu" là độ mạnh của style.** Với AivisSpeech, ô này điều khiển độ mạnh của style giọng. Mức 0.9–1.1 là an toàn; cao hơn dễ làm giọng bị cường điệu.
- **Ô "Tốc độ đọc" của kênh nhân thêm vào tốc độ của preset.** Ví dụ preset 0.91 với kênh ×1.1 thì engine đọc ở 0.91 × 1.1 × 0.92.

## 4. Gợi ý gán cho kênh theo cụm

| Cụm | Preset |
|---|---|
| K1 人生後半, K7, K11 ブッダの教え | 阿井田 茂 Calm |
| K2 tâm lý chung, K3 お金持ち, K6 | 阿井田 茂 ノーマル |
| K4, K5 脳科学 | fumifumi |
| K8 人間関係, K9, K10 ひとり時間 | morioki |
| Video dài dạng 寝ながら聴く 1時間 | morioki chậm |

## 5. Cài lại trên máy khác

Mở AivisSpeech Engine trước. Lệnh dưới đây cài 3 model, mỗi model khoảng 250 MB:

```powershell
foreach ($u in '47e53151-a378-46f3-abee-ce13aa07feb1','71e72188-2726-4739-9aa9-39567396fb2a','baaae3c0-7b22-4605-8ba5-80c959b41a48') { curl.exe -s -X POST http://127.0.0.1:10101/aivm_models/install --form-string "url=https://api.aivis-project.com/v1/aivm-models/$u/download?model_type=AIVMX" -w "$u HTTP %{http_code}`n" }
```

Kết quả `HTTP 204` nghĩa là đã cài xong. Nếu được, nên kiểm lại id style bằng `http://127.0.0.1:10101/speakers` cho chắc chúng giống các id ở bảng trên.

Sau đó mở app (server ở cổng 8099) và nạp 5 preset:

```powershell
foreach ($p in (Get-Content docs/voice/aivisspeech-presets.json -Raw -Encoding UTF8 | ConvertFrom-Json)) { Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8099/api/v1/voice/aivisspeech/presets -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes(($p | ConvertTo-Json))) | Out-Null; $p.name }
```

Preset đầu tiên được lưu sẽ thành giọng mặc định. Muốn đổi giọng mặc định thì vào Cài đặt → Giọng đọc → AivisSpeech.
