import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { buildMangaCueEvents, classifyDialogueCues, placementForCue } from './manga-caption.js';

const cues = (...texts: string[]) => texts.map((text, i) => ({ startMs: i * 1000, endMs: i * 1000 + 900, text }));

describe('classifyDialogueCues', () => {
  test('a whole 「…」 cue is dialogue, plain narration is not', () => {
    assert.deepEqual(classifyDialogueCues(cues('「うん」', '夕食の席で、妻が聞きました。')), [true, false]);
  });

  test('a spoken line running over several cues stays dialogue until 」', () => {
    assert.deepEqual(
      classifyDialogueCues(cues('「佐藤さんの柿の木、きれいですね。', '去年より実が大きいでしょう」', '和夫さんは笑いました。')),
      [true, true, false],
    );
  });

  test('a quote inside a narration sentence stays narration', () => {
    assert.deepEqual(
      classifyDialogueCues(cues('和夫さんは「いや、たまたまですよ」と笑って、', '「すごいね」の一言で済ませてしまうと、')),
      [false, false],
    );
  });

  test('a quote opened inside narration does not turn the next cue into dialogue', () => {
    assert.deepEqual(classifyDialogueCues(cues('和夫さんは「いや、', 'たまたまですよ」と笑った。')), [false, false]);
  });
});

describe('buildMangaCueEvents', () => {
  test('narration draws one box and one vertical-font event per column', () => {
    const out = buildMangaCueEvents('0:00:00.00', '0:00:01.00', '夕食の席で、妻の洋子さんが聞きました。', false);
    const lines = out.trim().split('\n');
    assert.equal(lines.filter(l => l.includes('MangaShape')).length, 1);
    const columns = lines.filter(l => l.includes('MangaGlyph'));
    assert.ok(columns.length >= 2);
    assert.ok(columns.every(l => l.includes('\\frz-90')));
    assert.equal(columns.map(l => l.split('}').pop()).join(''), '夕食の席で、妻の洋子さんが聞きました。');
  });

  test('two digits stay upright in one cell between vertical runs', () => {
    const out = buildMangaCueEvents('0:00:00.00', '0:00:01.00', '「64歳です」', true);
    assert.equal(out.split('\n').filter(l => l.includes('MangaShape')).length, 1);
    assert.match(out, /MangaDigit.*\}64\n/);
    assert.match(out, /MangaGlyph.*\}「\n/);
    assert.match(out, /MangaGlyph.*\}歳です」\n/);
  });
});

describe('corners', () => {
  const boxX = (out: string) => Number(/\\p1\}m (\d+)/.exec(out)![1]);

  test('narration box moves to the left edge for a left corner', () => {
    const right = buildMangaCueEvents('0:00:00.00', '0:00:01.00', '夕食の席で', false);
    const left = buildMangaCueEvents('0:00:00.00', '0:00:01.00', '夕食の席で', false, { narration: 'top-left' });
    assert.ok(boxX(right) > 1000);
    assert.equal(boxX(left), 28);
  });

  test('a cue takes the placement of the scene it overlaps most', () => {
    const placements = [
      { startMs: 0, endMs: 1000, narration: 'bottom-left' as const },
      { startMs: 1000, endMs: 5000, narration: 'top-left' as const },
    ];
    assert.equal(placementForCue(placements, { startMs: 800, endMs: 3000, text: 'x' })?.narration, 'top-left');
    assert.equal(placementForCue(placements, { startMs: 6000, endMs: 7000, text: 'x' }), undefined);
  });
});
