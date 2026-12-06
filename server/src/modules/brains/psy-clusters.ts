/**
 * The 11 content clusters (K1–K11) of the Japanese psychology niche, and the rules for tagging a video with one.
 * Single source for the jp-psy-trends brain prompt, the `npm run trends -- clusters` command used by the
 * jp-psy-trends Claude Code skill, and validation of saved findings. Cluster details (audience, sub-niches):
 * .claude/skills/jp-psy-cluster/references/clusters/k{n}.md
 */
export const PSY_CLUSTERS = [
  { id: 'K1', name: 'Hạnh phúc tuổi già' },
  { id: 'K2', name: 'Não tuổi già' },
  { id: 'K3', name: 'Tiền tuổi già' },
  { id: 'K4', name: 'Người thông minh' },
  { id: 'K5', name: 'Tài năng bị ẩn' },
  { id: 'K6', name: 'Tâm lý người giàu' },
  { id: 'K7', name: 'Dọn dẹp và buông bỏ' },
  { id: 'K8', name: 'Ranh giới quan hệ' },
  { id: 'K9', name: 'Gia đình' },
  { id: 'K10', name: 'Một mình, hướng nội' },
  { id: 'K11', name: 'Lời dạy chữa lành' },
] as const;

export type PsyClusterId = (typeof PSY_CLUSTERS)[number]['id'];

/**
 * Who carries the scenes of a cluster's videos, and what the channel mascot does there.
 * - `lead`: the mascot is the main character of most scenes (it stands in for the viewer / the story's person).
 * - `host`: scenes show Japanese people drawn with real faces (anime / manga); the mascot only hosts — the
 *   opening, chapter starts, explanations of studies with a visual metaphor, the closing — about 1 scene in 4.
 * - `rare`: people carry the video; the mascot appears at most in the opening and closing, or not at all.
 *
 * Source: docs/brains/images/2026-11-25-visual-mascot-theo-cum.md (41 hot videos per cluster) and
 * docs/brains/images/2026-12-02-shinri-zatsugaku-lab.md (a channel that moved from a faceless mascot to
 * anime people: median views ≈250 → ≈9,500). Read by the scene image flow, the remake planner, `scene-cli`
 * and the jp-psy-cluster / jp-psy-script-remake / jp-psy-scene-split skills.
 */
export type MascotRole = 'lead' | 'host' | 'rare';

export interface ClusterVisualPlan {
  cluster: PsyClusterId;
  /** Who most scenes show. */
  lead: 'mascot' | 'people';
  mascotRole: MascotRole;
  /** English: how to draw the people of this cluster's stories. */
  people: string;
  /** English: what the mascot does in this cluster's videos. */
  mascot: string;
  /** Vietnamese: why, for the skills and the user. */
  why: string;
}

/** Most scenes that may show the mascot for a role; above it the mascot crowds out the story. */
export const MASCOT_ROLE_MAX_SHARE: Record<Exclude<MascotRole, 'lead'>, number> = { host: 0.35, rare: 0.15 };

const HOST_MASCOT =
  'The mascot is the channel host, never a person in the story: it opens the video, introduces chapters, explains a study or an abstract idea by acting out a simple visual metaphor, and closes the video.';

export const CLUSTER_VISUAL_PLANS: Record<PsyClusterId, ClusterVisualPlan> = {
  K1: {
    cluster: 'K1',
    lead: 'people',
    mascotRole: 'host',
    people: 'warm Japanese anime illustration of Japanese people in their 60s and 70s with real faces and clear emotions: a married couple, old friends, grown children, neighbours; 2-3 people interacting in lived-in Showa-era homes, on the engawa, at the station, on a short trip; golden afternoon light',
    mascot: HOST_MASCOT,
    why: 'Dạng thắng của K1 là manga vợ chồng 60 tuổi và chuyện đời có người thật; kịch bản remake luôn có một người có tên xuyên suốt, nên cảnh truyện vẽ người, mascot chỉ dẫn chuyện.',
  },
  K2: {
    cluster: 'K2',
    lead: 'mascot',
    mascotRole: 'lead',
    people: 'soft watercolor elderly Japanese people, only when a doctor, researcher or family member is needed',
    mascot: 'The mascot stands in for the viewer: forgetting a name, lying awake at 3 a.m., doing a small brain exercise, sleeping peacefully. Calm, single-character scenes; it can carry the 寝ながら聴く sleep format alone.',
    why: 'Mascot màu nước và format 寝ながら (mascot ngủ, 1 ảnh) thắng ở K2; chủ đề là cơ thể và não của chính người xem.',
  },
  K3: {
    cluster: 'K3',
    lead: 'people',
    mascotRole: 'host',
    people: 'semi-realistic Japanese manga / anime: a couple in their 60s at the kitchen table with bills and a bankbook, at the bank counter, in the supermarket, at a part-time job; clear contrast between two people and strong but dignified emotions',
    mascot: HOST_MASCOT,
    why: 'Manga có người thật áp đảo K3 (8.750 và 6.146 view/giờ); không thấy video mascot nào thắng ở chuyện tiền.',
  },
  K4: {
    cluster: 'K4',
    lead: 'people',
    mascotRole: 'host',
    people: 'Japanese adults aged 40-70 in everyday situations that reveal how they think (a meeting, a conversation at a cafe, choosing at a shop), cool navy and purple palette with one warm light source',
    mascot: `${HOST_MASCOT} Here it is an intellectual host (glasses, calm), explaining biases on a dark stage.`,
    why: 'K4 thắng bằng tông tối, mascot "trí thức" dẫn và người trong tình huống đời thường; slide chữ tối giản thua.',
  },
  K5: {
    cluster: 'K5',
    lead: 'mascot',
    mascotRole: 'lead',
    people: 'gentle anime Japanese people as colleagues, family or friends who overlook the hero',
    mascot: 'The mascot is the quietly talented person the video is about: unnoticed at work or at home, then shown doing what it is good at. Warm sepia light.',
    why: 'Mascot ông cụ đeo kính kiểu "yếu mà mạnh" là dạng có ở K5; dữ liệu còn ít, nên đo rồi mới đổi.',
  },
  K6: {
    cluster: 'K6',
    lead: 'mascot',
    mascotRole: 'lead',
    people: 'modest Japanese people in their 60s, shop staff, a former banker, only as supporting characters',
    mascot: 'The mascot is the quietly wealthy person: a notebook at the supermarket checkout, an old but well-kept house, tea at a plain wooden table.',
    why: 'Mascot màu nước trong phòng Nhật cổ thắng nhất K6 (2.708 view/giờ).',
  },
  K7: {
    cluster: 'K7',
    lead: 'people',
    mascotRole: 'rare',
    people: 'Japanese people aged 60-75 sorting belongings in real rooms: crowded closets, cardboard boxes, old albums, a cleared room in soft daylight; the objects themselves are often the subject',
    mascot: 'The mascot appears at most in the opening and the closing scene, or not at all.',
    why: 'K7 thắng bằng người (chuyên gia, người thật trong nhà) và đồ vật cụ thể; manga 7選 và mascot gần như không có view.',
  },
  K8: {
    cluster: 'K8',
    lead: 'people',
    mascotRole: 'host',
    people: 'Japanese adults in tense everyday relationships (a neighbour, a colleague, a relative, a friend who takes advantage), faces showing discomfort, distance and relief; cool dusk palette, never cute',
    mascot: `${HOST_MASCOT} It is calm and protective, and is never the difficult person.`,
    why: 'K8 hợp tông lạnh, người thật trong quan hệ căng; mascot dễ thương lệch tông "cắt duyên".',
  },
  K9: {
    cluster: 'K9',
    lead: 'people',
    mascotRole: 'host',
    people: 'warm Japanese anime family scenes across 2-3 generations: parents in their 60s, grown children, daughter-in-law, grandchildren; homecoming at the door, the dinner table, a phone call; clear emotions on real faces',
    mascot: HOST_MASCOT,
    why: 'Manga chuyện đời và visual novel 熟年離婚 thắng K9; chuyện gia đình cần nhiều người có mặt thật.',
  },
  K10: {
    cluster: 'K10',
    lead: 'mascot',
    mascotRole: 'lead',
    people: 'distant small Japanese figures only, when a scene needs a crowd to be away from',
    mascot: 'The mascot enjoys being alone: a coastal train, a drive between hills, a cafe corner, a quiet room at night; wide views with the mascot small and content.',
    why: 'Mascot màu nước với khung cảnh rộng (tàu ven biển, lái xe) thắng K10 (1.518–1.667 view/giờ).',
  },
  K11: {
    cluster: 'K11',
    lead: 'mascot',
    mascotRole: 'lead',
    people: 'a monk or a teacher, drawn with dignity, only when a story needs one',
    mascot: 'The mascot is a dignified, non-cute figure who listens and lets go: a tatami room at dawn, a temple path, autumn mountains, steam over a hot spring; it can carry the 寝ながら聴く sleep format alone.',
    why: 'Mascot ngủ kiểu 寝ながら vượt xa hình Phật và ảnh stock ở K11.',
  },
};

/** "ja-psy-k1" / "K1" / "k1" → "K1"; anything else → null. */
export function clusterIdFromNiche(niche: string | undefined): PsyClusterId | null {
  const match = /^(?:ja-psy-)?k(\d{1,2})$/i.exec(niche?.trim() ?? '');
  if (!match) return null;
  const id = `K${Number(match[1])}`;
  return PSY_CLUSTERS.find(c => c.id === id)?.id ?? null;
}

/** Visual plan of a channel niche (ja-psy-k1…) or cluster id; null outside the Japanese psychology clusters. */
export function clusterVisualPlan(niche: string | undefined): ClusterVisualPlan | null {
  const id = clusterIdFromNiche(niche);
  return id ? CLUSTER_VISUAL_PLANS[id] : null;
}

/**
 * Note for the remake planner (English, like the remake prompts): who the pictures will show, so the story
 * is written with drawable people and places. Empty outside the clusters.
 */
export function clusterRemakeVisualNote(niche: string | undefined): string {
  const plan = clusterVisualPlan(niche);
  if (!plan) return '';
  if (plan.lead === 'people') {
    return (
      `Visual plan of this channel (${plan.cluster}): the pictures show Japanese people with real faces (${plan.people}). ` +
      'So the named person of the story must have 1-2 other named people around them (spouse, friend, child, colleague) and the chapters must happen in concrete places that can be drawn, with something visible happening (a conversation at the table, a phone call, a walk, a visit). ' +
      'Explanations of studies are spoken by the narrator to the viewer, not by a story character. The narrator speaks as the channel and never claims to be one of the story people.'
    );
  }
  return (
    `Visual plan of this channel (${plan.cluster}): the pictures are built around the channel mascot, who acts out the viewer's experience (${plan.mascot}) ` +
    'Keep the cast small: one named person whose moments can be shown by a single character alone (at home, on a walk, at night, in a quiet place), and prefer calm one-person moments over crowded scenes.'
  );
}

/** The visual plan table for the skills (`npm run -s trends -- clusters`). */
export function clusterVisualPlanRules(): string {
  const rows = Object.values(CLUSTER_VISUAL_PLANS).map(
    plan =>
      `| ${plan.cluster} | ${plan.lead === 'people' ? 'người (anime, mặt thật)' : 'mascot'} | ${plan.mascotRole}${plan.mascotRole === 'lead' ? '' : ` ≤${Math.round(MASCOT_ROLE_MAX_SHARE[plan.mascotRole] * 100)}%`} | ${plan.why} |`,
  );
  return `# Hình chính và vai mascot theo cụm
Luồng ảnh của app, kịch bản remake và skill tách cảnh đều theo bảng này (server/src/modules/brains/psy-clusters.ts).
- lead: mascot là nhân vật chính của đa số cảnh (luồng mascot_scenes).
- host: cảnh truyện vẽ người Nhật có mặt thật theo dàn nhân vật tham chiếu; mascot là một nhân vật trong dàn, chỉ dẫn chuyện (mở video, đầu chương, giải thích nghiên cứu bằng ẩn dụ, kết).
- rare: người dẫn dắt video; mascot chỉ ở cảnh mở và cảnh kết, hoặc không có.

| Cụm | Hình chính | Vai mascot | Vì sao |
|---|---|---|---|
${rows.join('\n')}`;
}

/** Marks a video outside the niche (still worth listing as a market signal). */
export const OFF_NICHE = 'off';

export interface ClusterTag {
  id: PsyClusterId | typeof OFF_NICHE;
  unsure: boolean;
}

/** "K2", "k2", "K2?" (unsure) → { id: 'K2', unsure }; "off" / "—" / "-" → OFF_NICHE. Anything else → null. */
export function parseClusterTag(raw: string | undefined): ClusterTag | null {
  const text = raw?.trim();
  if (!text) return null;
  if (/^(off|—|-|ngoài ngách)$/i.test(text)) return { id: OFF_NICHE, unsure: false };
  const match = /^k(\d{1,2})(\?)?$/i.exec(text);
  if (!match) return null;
  const id = `K${Number(match[1])}`;
  const cluster = PSY_CLUSTERS.find(c => c.id === id);
  return cluster ? { id: cluster.id, unsure: Boolean(match[2]) } : null;
}

export function clusterName(id: string): string {
  return PSY_CLUSTERS.find(c => c.id === id)?.name ?? id;
}

/**
 * What kind of production the source video is. The cluster says WHAT it is about; the source type says
 * whether our channels (narrated, illustrated, no real people on camera) can remake it, or only borrow its topic.
 */
export const SOURCE_TYPES = [
  { id: 'narrated', name: 'Thuyết minh', remake: 'full', hint: 'giọng đọc giải thích + ảnh minh hoạ / mascot / stock (dạng của kênh mình)' },
  { id: 'manga', name: '漫画 / truyện', remake: 'full', hint: 'truyện tranh, visual novel, kể chuyện nhân vật hư cấu' },
  { id: 'real-host', name: 'Người thật dẫn', remake: 'claims', hint: 'chuyên gia, host thật nói trước camera hoặc podcast; ý kiến và trải nghiệm là của người đó' },
  { id: 'real-vlog', name: 'Vlog quay thật', remake: 'topic', hint: 'quay đời sống thật của người thật (vợ chồng đi du lịch, nấu ăn, đi làm), sức hút nằm ở con người và cảnh thật' },
  { id: 'persona', name: 'Nhập vai người thật', remake: 'topic', hint: 'nói ở ngôi thứ nhất như thể là một người nổi tiếng có thật (【斎藤一人】, 【瀬戸内寂聴】…), thường là giọng AI; lời "trích" có thể bịa' },
] as const;

export type SourceTypeId = (typeof SOURCE_TYPES)[number]['id'];

export function parseSourceType(raw: string | undefined): SourceTypeId | null {
  const text = raw?.trim().toLowerCase();
  if (!text) return null;
  return SOURCE_TYPES.find(type => type.id === text)?.id ?? null;
}

export function sourceTypeName(id: string): string {
  return SOURCE_TYPES.find(type => type.id === id)?.name ?? id;
}

/** True when only the topic of the source may be reused, not its content. */
export function isTopicOnlySource(id: string | undefined): boolean {
  return SOURCE_TYPES.find(type => type.id === id)?.remake === 'topic';
}

/**
 * Extra instruction for the remake planner when the source is not a narrated explainer (English, like the
 * remake prompts). Empty for sources our channels can remake as they are.
 */
export function sourceTypeRemakeNote(id: string | undefined): string {
  switch (id) {
    case 'real-vlog':
      return 'The reference video is a real-life vlog: real people filmed in their own daily life. Our channel cannot film real people, so borrow ONLY the theme and what viewers enjoy about it. Do not retell their trip, meals, home, money or words, and do not present their life as a case study. Build the video from psychology, studies and your own fictional named person instead.';
    case 'persona':
      return 'The reference video speaks in the first person as a real famous person (for example 斎藤一人). Do NOT speak as that person, do not use their name in the title, and do not quote or paraphrase sayings from the transcript as their words: such videos are often AI voices and the sayings may be invented. Borrow only the theme. Our narrator speaks as the channel itself; if you cite a real person, use only well-known, verifiable words and say whose they are.';
    case 'real-host':
      return 'The reference video is presented by a real expert or host. Their personal experiences and opinions are theirs: do not reuse them or present them as facts. Re-check any claim before using it.';
    default:
      return '';
  }
}

export const SOURCE_TYPE_RULES = `# Loại nguồn (sourceType)
Ngoài cụm, gắn mỗi video một loại nguồn. Loại nguồn quyết định kênh mình (thuyết minh, minh hoạ, không quay người thật) remake được tới đâu:
${SOURCE_TYPES.map(type => `- \`${type.id}\` (${type.name}): ${type.hint}. Remake: ${type.remake === 'full' ? 'được' : type.remake === 'claims' ? 'được, nhưng không lấy trải nghiệm / ý kiến riêng của người dẫn' : 'CHỈ lấy chủ đề'}.`).join('\n')}
Nhìn tiêu đề, tên kênh, thời lượng và mô tả: 【旅暮らし】【夫婦vlog】, kênh mang tên đôi vợ chồng, 40+ phút đời sống → \`real-vlog\`. Tên người nổi tiếng trong 【】 ở đầu tiêu đề kiểu "【斎藤一人】…" mà kênh không phải của người đó → \`persona\`. Không chắc thì chọn \`narrated\`.`;

export const CLUSTER_RULES = `# Xếp video vào cụm K1–K11

Mỗi video được gán **1 cụm chính** và có thể thêm **1 cụm phụ** khi video rõ ràng chạm sang cụm khác. Xếp theo **chủ đề của nội dung**, không theo format. Format (寝ながら聴く, 実は〇〇です, 漫画, 名言朗読, 脳トレ…) ghi ở một trường riêng.

## Dấu hiệu nhận ra từng cụm
| Cụm | Tên | Dấu hiệu trong tiêu đề / chủ đề |
|---|---|---|
| K1 | Hạnh phúc tuổi già | 60代/70代 + 幸せ・品がある・格が違う・口癖・習慣・精神年齢・年を重ねる・人生後半の生き方・定年後の暮らし; 60代女性 + 運・習慣; người già "sống đẹp" |
| K2 | Não tuổi già | 脳・脳科学 + tuổi già, 物忘れ・記憶力・認知症予防・ボケ防止・脳トレ・間違い探し; giấc ngủ và cơ thể ban đêm (夜中に目が覚める・眠りが浅い・夜中のトイレ), スマホと脳 |
| K3 | Tiền tuổi già | 年金・老後資金・退職金・貯金・隠れ貧困・年金いくら・生活費・引退か働くか (góc tiền) |
| K4 | Người thông minh | IQ・頭がいい人・地頭・賢い人の考え方・知性・思考のクセ・認知バイアス; hành vi đời thường lộ trí tuệ |
| K5 | Tài năng bị ẩn | 才能・隠れた才能・天才・過小評価・本当は優秀・内向型の強み (nhấn vào năng lực) |
| K6 | Tâm lý người giàu | お金持ち・資産・物欲がない人・お金に愛される・お金の使い方 (góc người giàu / tâm lý chi tiêu, không phải lo lương hưu) |
| K7 | Dọn dẹp và buông bỏ | 片付け・捨てる・物を減らす・生前整理・散らかった部屋・ミニマリスト (đồ vật cụ thể) |
| K8 | Ranh giới quan hệ | 縁を切る・離れる・距離を置く・関わらない・嫌な人・マウント・危険な人・連絡を断つ・いい人をやめる |
| K9 | Gia đình | 子ども・孫・親・嫁姑・帰省・夫婦・定年後の夫/妻・同居・実家 |
| K10 | Một mình, hướng nội | 一人・ひとり時間・孤独・友達が少ない・群れない・内向型・HSP・おひとりさま・一人旅・一人外食 |
| K11 | Lời dạy chữa lành | ブッダ・仏教・禅・お釈迦様・執着を手放す・諸行無常・名言・偉人の言葉 (五木寛之, 瀬戸内寂聴, 斎藤一人, 中村天風, 佐藤愛子…) + mục đích làm lòng nhẹ; 寝ながら聴く kiểu xoa dịu lo âu, tự trách |

## Luật khi có nhiều cụm cùng khớp
1. Chủ thể "賢い人" + hành động quan hệ (rời đi, cắt đứt, giữ khoảng cách) → K8, phụ K4. Chỉ xếp K4 khi chủ đề là trí tuệ hay cách nghĩ.
2. Người xấu / khó chịu trong gia đình (親 độc hại, 嫁姑 căng thẳng, giữ khoảng cách với con) → K8, phụ K9. Mong được con cháu quý → K9.
3. Một mình: nhấn sự bình yên, ổn khi một mình → K10; nhấn tài năng, sức mạnh ẩn của người một mình → K5, phụ K10.
4. Tiền: lo đủ sống, lương hưu → K3; tò mò người giàu sống thế nào → K6.
5. Buông bỏ: đồ vật → K7; chấp niệm tinh thần qua lời Phật, danh ngôn → K11; buông bỏ để sống vui tuổi già, không dựa vào lời dạy → K1.
6. Danh ngôn/偉人 + 老後の幸せ: chủ đề là sống hạnh phúc khi già → K1, phụ K11; chủ đề là an ủi, gỡ lo âu → K11.
7. Giấc ngủ: chuyện cơ thể, não ban đêm (thức giấc lúc 3 giờ, đi vệ sinh đêm) → K2. Format 寝ながら聴く để xoa dịu cảm xúc thì xếp theo cảm xúc chính: lo già → K1, mệt vì người khác → K8 hoặc K10, tự trách và lo âu → K11.
8. Nghỉ hưu 60 hay 65: góc tiền → K3; góc tâm lý buông chấp niệm, sống sau nghỉ hưu → K1.
9. Hành vi đời thường "実は〇〇です": xếp theo hành vi. Một mình → K10; lộ trí tuệ → K4; tuổi già → K1; giấc ngủ → K2.
10. Vẫn phân vân thì chọn cụm có khán giả và động lực bấm xem khớp nhất, và thêm "?" sau mã cụm (ví dụ "K1?").

## Ngoài ngách
Gán cụm "off" khi video là: tình cảm nam nữ hay tán tỉnh (恋愛, dark psychology), khoa học hay tiến hoá cho khán giả chung, tin tức thuần không có góc tâm lý, mẹo sức khoẻ hay ăn uống không có góc tâm lý hoặc não bộ, giải trí. Vẫn lưu nếu view/giờ cao, vì đó là tín hiệu thị trường.`;
