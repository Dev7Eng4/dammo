# Thông tin chung cho mọi cụm

## Bối cảnh
- dammo làm kênh YouTube tâm lý học / khoa học não bộ tiếng Nhật, khán giả chính là người Nhật lớn tuổi, nhiều kênh dùng mascot.
- Ngách lớn khoảng 153 triệu lượt xem/tháng; 11 cụm K1–K11 là 11 niche `ja-psy-k1`…`ja-psy-k11` trong dammo, mỗi niche có prompt meta riêng ở `server/data/prompts/ja/metadata_tlnb_k*/step-1.js` (format title + thumbnail A–D).
- Mỗi kênh: cụm chính ~80% video, cụm giáp ranh ~20%.

## Bảng cụm
| Mã | Cụm | Chính + giáp ranh |
|---|---|---|
| K1 | Hạnh phúc tuổi già | ① Nửa sau cuộc đời + ⑧ Lời dạy |
| K2 | Não tuổi già | ① + ② Trí tuệ, não bộ |
| K3 | Tiền tuổi già | ① + ③ Tiền, giá trị sống |
| K4 | Người thông minh | ② + ⑦ Hành vi đời thường |
| K5 | Tài năng bị ẩn | ② + ⑥ Một mình, hướng nội |
| K6 | Tâm lý người giàu | ③ + ⑦ |
| K7 | Dọn dẹp và buông bỏ | ③ + ① |
| K8 | Ranh giới quan hệ | ④ Người khó chịu + ⑤ Gia đình |
| K9 | Gia đình | ⑤ + ① |
| K10 | Một mình, hướng nội | ⑥ + ① |
| K11 | Lời dạy chữa lành | ⑧ + ① (không dùng mascot dễ thương) |

## Hình chính và vai mascot theo cụm
Bảng gốc nằm trong code (`server/src/modules/brains/psy-clusters.ts`, in bằng `cd server && npm run -s trends -- clusters`). Luồng ảnh của app, kịch bản remake và skill tách cảnh đều theo bảng này. Khi bảng đổi thì theo bảng trong code.

| Cụm | Hình chính của cảnh | Vai mascot |
|---|---|---|
| K1, K3, K9 | người Nhật vẽ anime / manga, có mặt và cảm xúc thật, 2–3 người tương tác | **host**: mở video, đầu chương, giải thích nghiên cứu bằng ẩn dụ, kết; ≤35% cảnh; không bao giờ đóng vai người trong truyện |
| K4, K8 | người trong tình huống đời thường, tông tối và lạnh | **host** (K4: dáng "trí thức"; K8: điềm tĩnh, che chở, không bao giờ là người xấu) |
| K7 | người và đồ vật trong nhà thật | **rare**: chỉ cảnh mở và cảnh kết, hoặc không có |
| K2, K5, K6, K10, K11 | mascot màu nước | **lead**: nhân vật chính, đóng vai người xem; K2 / K10 / K11 gánh được format 寝ながら một mình |

Vì sao: người xem 50–70 tuổi phản ứng mạnh với người có mặt và cảm xúc thật. Kênh 心理雑学ラボ đổi từ nhân vật đầu trứng sang anime người Nhật, view trung vị từ khoảng 250 lên khoảng 9.500 (`docs/brains/images/2026-12-02-shinri-zatsugaku-lab.md`). Mascot vẫn thắng ở các cụm về cảm giác của chính người xem (ngủ, não, một mình, buông bỏ) (`docs/brains/images/2026-11-25-visual-mascot-theo-cum.md`).

## Tên kênh đã có (không trùng, không na ná)
Kênh của người dùng: ふしぎな自分図鑑, 暮らしのたたみ方, もうひとつのものさし, 心理のとまり木, 脳の余白 LABO, 凪の心理学, 孤高の知恵・老後の脳科学, 年輪の心理学, 孤高の心理ラボ, 静かなる才・日本, 智慧のひとり時間ラボ, 大人のソロ心理学, 片付け心理ラボ, 成熟の脳科学.
Kênh trong ngách: 日常心理学, 人間と心, やさしい心理学, 心理の解剖室, 人間のトリビア, 深淵回廊, シニアの整え知恵, 心理学研究室, 人生の知らせ, 心がほっとする人生学.

## Luật chung
- Nội dung cho người xem viết bằng tiếng Nhật tự nhiên, lịch sự (です・ます); giải thích cho người dùng viết bằng tiếng Việt.
- Không bịa nghiên cứu, số liệu, tên chuyên gia; không chẩn đoán y tế hay tâm lý; không hứa làm giàu, chữa khỏi.
- Tôn trọng người lớn tuổi: không chế giễu tuổi già, không giọng dỗ trẻ con.
