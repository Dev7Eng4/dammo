# {K} mascot — 3 prompt tạo mascot

Mục tiêu: 3 prompt tiếng Anh, mỗi prompt tạo **một ảnh tham chiếu nhân vật** (reference sheet) trên Google Flow, theo đúng bố cục mascot đang dùng trong dammo:
- nền trắng trơn;
- 4 góc nhìn;
- 6 đầu biểu cảm;
- 5 tư thế.

Ảnh này được tải lên làm mascot kênh. Hệ thống đọc nó để viết hồ sơ mascot và vẽ thumbnail, nên nó phải là ảnh tham chiếu sạch, không phải một cảnh minh hoạ.

## Bước 0: Đọc dữ liệu thắng mới nhất
Đọc các công thức hình mà bộ não `images` đã học từ video đang nổ:

```bash
cd server && npm run -s brain -- call images read_memory '{"brainId":"images","kind":"pattern","days":60}'
```

Báo cáo gốc nằm ở `docs/brains/images/` (file mới nhất), kèm ảnh ghép bìa và khung hình theo cụm.

Pattern trong bộ não mới hơn mục "Luật thắng" bên dưới. Nếu hai bên khác nhau thì theo bộ não, và nói cho người dùng biết điều gì đã đổi. Nếu bộ não trống thì dùng luật bên dưới.

## Luật thắng của ngách
Nguồn: 41 video nóng K1–K11 được xem bìa và khung hình ngày 25/11/2026 (`docs/brains/images/2026-11-25-visual-mascot-theo-cum.md`).

Format mascot thắng nhất ngách là **mascot "đầu tròn trắng"**. Nó xuất hiện ở 16/41 video, trung vị khoảng 1.100 view/giờ, và ít nhất 9 kênh đối thủ đang dùng. Mascot mới phải **giữ những gì làm nó thắng** nhưng **không được giống nó**.

**Giữ (vì sao thắng):**
1. **Mặt cực giản, đọc được ở cỡ bìa nhỏ:** mắt chấm hoặc vạch cong, miệng nhỏ, không mũi hoặc mũi rất nhỏ, má hồng nhẹ. Biểu cảm phải rõ khi bìa chỉ rộng 160 px.
2. **Không có tuổi cụ thể, gần như không có giới:** người xem 50–70 tự soi mình vào được. Tuổi được gợi bằng **trang phục và phụ kiện** (cardigan len, yukata, khăn choàng, kính tròn), không bằng nếp nhăn.
3. **Thân tỉ lệ người lớn thon, khoảng 3,5–4 đầu**, tay có ngón đơn giản. Nhờ vậy mascot làm được việc đời thường trong cảnh: rót trà, ngủ trong futon, lái xe, ngồi hiên. Mascot chibi 2 đầu tay tròn không cầm nắm được và trông như đồ chơi trẻ con.
4. **Nét vẽ hợp cảnh màu nước:** viền mảnh nâu đậm, tô mềm, có chút sắc độ. Cảnh thắng là tranh màu nước phòng Nhật, ánh vàng chiều hoặc trăng đêm. Mascot tô phẳng kiểu vector trên nền trơn là dạng thua (v8mE1P-3ERs: 9 view/giờ).
5. **Đổi vai bằng quần áo:** thiết kế gốc phải đơn giản để sau này vẽ thêm vợ hoặc chồng, cháu, bạn bằng cách đổi áo, tóc, phụ kiện mà vẫn nhận ra cùng một "loài" nhân vật.
6. **Biểu cảm đủ hai đầu:** dịu (nhắm mắt thư thái, mỉm cười) cho cảnh trong video, và **mạnh** (há miệng cười, đổ mồ hôi, ngạc nhiên tròn mắt) cho bìa. Bìa thắng có mascot chiếm 1/3–1/2 khung với biểu cảm phóng đại.
7. **Phải nằm ngủ được:** format 寝ながら聴く 1–2 giờ dùng một ảnh tĩnh mascot ngủ trong futon cả video mà vẫn 1.000–2.000 view/giờ. Ở các cụm hợp format này (K2, K5, K6, K10, K11), **một trong 5 tư thế phải là nằm ngủ nghiêng, mắt nhắm** (`lying asleep on the side, eyes closed, peaceful`).

**Tránh:**
- **Bất kỳ biến thể "quả cầu trắng má hồng"** (đầu trắng trơn, mắt chấm, má hồng): đã bão hoà, người xem tưởng là kênh khác.
- Các kiểu đã phổ biến khác: đầu tròn màu cam, người que trắng, người 3D đen không mặt (đã có kênh K8 dùng), nhân vật có bản quyền.
- Tô phẳng vector không sắc độ.
- Đường viền đen dày kiểu sticker trẻ em.
- Dấu hiệu tuổi chế giễu: lưng còng quá mức, gậy, răng giả.

**Cách tạo khác biệt mà vẫn giữ luật:** đổi **hình đầu và chất liệu**, giữ mặt giản. Ví dụ:
- đầu hình giọt nước, hạt gạo, viên đá cuội, bánh mochi dẹt, hoặc mặt trăng khuyết;
- da màu (xám đá, be giấy washi, xanh khói, lam chàm nhạt) thay vì trắng trơn;
- một **dấu hình nhận diện** trên đầu, nhìn thấy ngay ở cỡ nhỏ: một sợi tóc xoăn, vệt màu như vân gỗ, chiếc mũ len gắn liền.

Silhouette phải nhận ra được khi tô đen toàn bộ.

**Bằng chứng mới (02/12/2026): người có mặt thật thắng mascot không mặt ở cảnh truyện.** Kênh 心理雑学ラボ đổi từ nhân vật đầu trứng sang anime retro vẽ người Nhật 50–65 tuổi; view trung vị từ khoảng 250 lên khoảng 9.500, mọi video trên 10k đều thuộc giai đoạn vẽ người. Vì vậy app giờ **chia vai mascot theo cụm** (bảng "Hình chính và vai mascot theo cụm" trong `common.md`, gốc ở `server/src/modules/brains/psy-clusters.ts`). Thiết kế mascot phải hợp **vai** của nó.

## Vai mascot quyết định thiết kế

Bước đầu tiên: tra vai của cụm, rồi thiết kế theo đúng mục dưới.

### Vai `lead` (K2, K5, K6, K10, K11): mascot là nhân vật chính
Mascot đóng vai người xem trong gần như mọi cảnh. Theo đủ "Luật thắng" ở trên.
- Phải làm được việc đời thường một mình: rót trà, đi dạo, nằm ngủ, ngồi tàu.
- K2, K10, K11: một trong 5 tư thế phải là nằm ngủ nghiêng (format 寝ながら).
- K11: trang nghiêm, tỉ lệ người thật, không dễ thương.

### Vai `host` (K1, K3, K4, K8, K9): mascot dẫn chuyện bên cạnh dàn người anime
Cảnh truyện do app vẽ **người Nhật có mặt thật** (dàn nhân vật tham chiếu riêng mỗi video). Mascot chỉ xuất hiện khoảng 1 cảnh trong 4: mở video, đầu chương, giải thích nghiên cứu bằng một ẩn dụ đơn giản, kết video, và góc bìa. Thiết kế phải:
1. **Đứng cạnh người anime mà không lạc tông:** cùng kiểu nét anime ấm (viền mảnh nâu đậm, tô cel mềm), không chibi 2 đầu, không đồ chơi. Thân khoảng 4–5 đầu để đứng cạnh người cao 6–7 đầu mà vẫn hợp.
2. **Nhìn là biết "người dẫn", không lẫn với nhân vật truyện:** không phải người già bình thường (người xem sẽ tưởng là ông Sato trong truyện). Dùng hình thể không phải người hoặc nửa người (cú, mèo, hạt giống, ngọn đèn lồng có mặt, cuốn sổ biết nói…) kèm một món "nghề dẫn": kính, sổ tay, cây bút, cây chỉ nhỏ.
3. **Tư thế của người dẫn** (thay 5 tư thế mặc định): `polite bow to greet the viewer`, `presenting with one open palm`, `pointing at a small blank board`, `holding an open notebook and thinking`, `waving goodbye`.
4. **Biểu cảm**: đủ dịu (mỉm cười, gật gù) cho cảnh dẫn, và một biểu cảm mạnh cho bìa.
5. K4: dáng "trí thức" (kính, áo vest hoặc khăn), nổi trên nền navy / tím. K8: điềm tĩnh, che chở, màu lạnh; không bao giờ giống "người khó chịu". K3: gọn gàng, đáng tin (gợi sổ tiết kiệm, không gợi giàu sang).

`{BODY}` cho vai host: `a non-human or half-human presenter character about 4 to 5 heads tall in warm Japanese anime line art (thin dark-brown outlines, soft cel shading) so it can stand next to anime people, expressive simple face, hands that can hold a notebook and point`.

### Vai `rare` (K7): gần như không dùng mascot
Video K7 dẫn bằng người và đồ vật. Nói với người dùng là **kênh K7 có thể không cần mascot**. Nếu họ vẫn muốn (cho avatar, bìa), làm như vai host nhưng đơn giản hơn: chỉ cần cảnh chào ở đầu và cảnh kết.

## Thiết kế 3 nhân vật
Đọc phần "Mascot" trong file cụm, rồi thiết kế 3 nhân vật:
- **Theo đủ "Luật thắng" ở trên**, cộng "Dạng thắng" và "Phong cách vẽ" của file cụm.
- **Khác 3 thiết kế đã có** trong file cụm (người dùng cần mascot mới cho kênh mới). Chỉ dùng lại khi người dùng nói rõ muốn bản gốc.
- **Khác nhau rõ** về hình đầu, màu chính và vai (một nhân vật trung tính, một gợi nữ, một gợi nam, hoặc một cặp), để mỗi kênh cùng cụm có mascot riêng.
- **Màu chính tương phản** với "Giao diện thumbnail của cụm" (nền ấm thì mascot màu lạnh và ngược lại). Ghi mã màu kèm tên màu. Màu da hoặc đầu và màu áo phải khác nhau để không thành một khối.
- **Đúng 1 món đồ đặc trưng** gắn với chủ đề cụm (ví dụ kính đẩy lên trán cho cụm não tuổi già). Món đồ phải cầm được trong cảnh đời thường.
- Người xem là người Nhật lớn tuổi: dấu hiệu tuổi tinh tế, không chế giễu tuổi già.
- K11 (video lời dạy): nhân vật trang nghiêm, tỉ lệ người thật, không dễ thương (xem file k11).

**Tự chấm trước khi trả lời.** Mỗi thiết kế phải qua đủ 6 câu; câu nào "không" thì sửa:
1. Nhìn bóng đen có nhận ra không, và có khác quả cầu trắng má hồng không?
2. Mặt có đủ giản để biểu cảm đọc được ở 160 px không?
3. Vai lead: có rót trà, lái xe, nằm ngủ được với tỉ lệ thân này không? Vai host: đứng cạnh một người anime 65 tuổi có hợp nét không, và có ai nhầm nó là nhân vật trong truyện không?
4. Có đổi áo để thành vợ hoặc chồng, cháu mà vẫn nhận ra không?
5. Màu có nổi trên nền bìa của cụm không?
6. Nét vẽ có hợp với cảnh màu nước hoặc cảnh của cụm không?

## Mẫu prompt (giữ nguyên thứ tự: loại ảnh trước, nhân vật sau)
Điền `{SUBJECT}`, `{EXPRESSIONS}`, `{POSES}`, `{CONCEPT}`, `{DESIGN}`, `{STYLE}`, `{BODY}`:
- `{SUBJECT}`: `ONE character`. Cặp đôi thì dùng `ONE elderly couple (husband and wife always together)`.
- `{EXPRESSIONS}` / `{POSES}` / `{STYLE}`: lấy từ phần Mascot của file cụm. Nếu cụm hợp format 寝ながら, đảm bảo trong 5 tư thế có `lying asleep on the side, eyes closed, peaceful`. Đảm bảo trong 6 biểu cảm có ít nhất một biểu cảm mạnh cho bìa (`big open-mouth laugh`, `wide-eyed surprise with a sweat drop`…).
- `{BODY}`:
  - Vai lead (mặc định): `a simple distinctive head on a slim adult body about 3.5 to 4 heads tall, simple hands with soft fingers that can hold a teacup, minimal facial features (small eyes, tiny mouth, faint blush) that read clearly at thumbnail size`.
  - Vai host (K1, K3, K4, K8, K9): câu `{BODY}` ở mục "Vai `host`" phía trên.
  - K11 (video lời dạy): `realistic adult proportions, dignified and respectful, never chibi or cartoonish`.
- Vai host: `{POSES}` là 5 tư thế người dẫn ở mục "Vai `host`", không lấy tư thế trong file cụm.

```
Character reference sheet (model sheet) of {SUBJECT} for a YouTube mascot, on a PURE WHITE background. This is NOT a scene and NOT an illustration of a story. Layout like a sticker sheet: top-left, 4 full-body turnaround views in a row (front, three-quarter, side, back), standing neutral; top-right, a 3x2 grid of 6 head-only expression close-ups: {EXPRESSIONS}; bottom row, 5 full-body poses: {POSES}. Character: {CONCEPT} {DESIGN} Style: {STYLE} Clean character-sheet look, {BODY}. Same proportions, colors and outfit in every drawing. Only a soft gray oval shadow under the feet. No floor, no room, no furniture, no trees, no sky, no scenery, no props except the signature item, no text, no labels, no numbers, no logo, no watermark, no other characters.
```

- `{CONCEPT}` là một câu: nhân vật là ai, tính cách.
- `{DESIGN}` mô tả cố định: hình đầu và màu da (kèm mã), mắt, dấu hình nhận diện, tóc hoặc mũ, trang phục (kèm mã màu), món đồ đặc trưng, tỉ lệ đầu thân.
- Không viết "white round head" hay "rosy cheeks on a white face": đó là kiểu đã bão hoà.

## Định dạng trả lời
Tiêu đề `{K} mascot — {tên cụm}`, rồi hai dòng:
- Format nhân vật nào đang thắng ở cụm này (lấy từ "Dạng thắng" trong file cụm hoặc từ bộ não `images`).
- **Vai mascot của cụm** (lead / host / rare) và điều đó nghĩa là gì trong video: app vẽ cảnh quanh mascot, hay vẽ người và mascot chỉ dẫn chuyện.

Sau đó, với mỗi nhân vật:

### {số}. {tên nhân vật tiếng Việt}
- Ý tưởng: 1–2 câu tiếng Việt: vì sao hợp cụm, khác mascot đầu tròn trắng ở đâu, màu nổi trên nền nào.
- Tự chấm: 6/6, hoặc ghi câu nào còn yếu.
- Prompt (trong code block để copy):
```
...
```

Cuối cùng, 2–3 dòng nhắc cách dùng:
- Dùng chế độ tạo ảnh trên Flow, tỉ lệ 16:9. Bỏ bản nào có cảnh nền.
- Nếu Flow hay ra cảnh thì đính kèm mascot cũ làm mẫu bố cục và thêm câu đầu `Use the same sheet layout as the reference image, but draw this new character:`.
- Nếu mã màu bị vẽ thành chữ thì xoá mã, giữ tên màu.
- Ở cụm hợp format 寝ながら, gợi ý tạo thêm một ảnh cảnh mascot ngủ trong phòng tatami đêm để làm video 1 giờ.
