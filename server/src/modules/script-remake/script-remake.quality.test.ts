import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BEAT_MARK, beatProblems, chapterProblems, hookProblems, isBeatMark, rhythmProblems, sourceCopiedSentences } from './script-remake.quality.js';

const SOURCE =
  '実験では学生たちに少し恥ずかしい絵柄のシャツを着せて、大勢のいる部屋に入ってもらいました。' +
  '週末に孫が遊びに来たんですよ、と声をかけられたとしましょう。';

describe('source copy check', () => {
  test('flags sentences that reuse 15+ characters of the reference wording, ignoring punctuation', () => {
    const copied = '実験では、学生たちに少し恥ずかしい絵柄のシャツを着せました。';
    const own = 'コーネル大学の研究では、目立つ人物の顔が描かれた服を着た学生が教室に入りました。';
    assert.deepEqual(sourceCopiedSentences([copied, own], SOURCE), [copied]);
  });

  test('short shared phrases are not copying', () => {
    // 「週末に孫が遊びに来た」 is 10 characters: too short to count.
    assert.deepEqual(sourceCopiedSentences(['先週末に孫が遊びに来たという田中さん。'], SOURCE), []);
  });

  test('chapterProblems reports copied sentences only when a source is given', () => {
    const sentences = ['実験では学生たちに少し恥ずかしい絵柄のシャツを着せて部屋に入ってもらいます。'];
    const base = { sentences, previous: [], targetChars: sentences[0]!.length };
    assert.equal(chapterProblems(base).some(p => p.includes('参考動画')), false);
    const withSource = chapterProblems({ ...base, source: SOURCE });
    assert.equal(withSource.filter(p => p.includes('参考動画')).length, 1);
    assert.match(withSource.find(p => p.includes('参考動画'))!, /1文ある/);
  });
});

describe('hook, rhythm and beats', () => {
  test('stock openers in the first 30 seconds are reported once, with the phrase', () => {
    const problems = hookProblems(['皆さん、こんにちは。', '今回は、年を重ねても好かれる人の習慣についてお話しします。', '夜の居酒屋で、野口さんはひとりで座っていました。']);
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /挨拶/);
    assert.match(problems[0]!, /今回は/);
  });

  test('a hook that opens on a scene passes', () => {
    assert.deepEqual(hookProblems(['玄関で靴を履いたまま、佐藤さんは五分も立っていました。', 'この動画を見終わるころ、その理由と、明日から変えられる一言がわかります。']), []);
  });

  test('openers past the first 30 seconds are not the hook', () => {
    const long = Array.from({ length: 6 }, (_, i) => `朝の台所で湯をわかしながら、佐藤さんは昨日の会話を思い出していた${i}。`);
    assert.deepEqual(hookProblems([...long, '今回は、その理由をお話しします。']), []);
  });

  test('sentences of the same length read as a drone', () => {
    const even = Array.from({ length: 10 }, (_, i) => `同じくらいの長さの説明の文がここに並んでいて単調に聞こえる${i}。`);
    assert.equal(rhythmProblems(even).some(p => p.includes('単調')), true);
    const varied = [...even.slice(0, 7), 'それだけです。', '「ありがとう」', 'ふっと肩が軽くなりました。'];
    assert.equal(rhythmProblems(varied).some(p => p.includes('単調')), false);
  });

  test('AI hedges over their limit are counted per chapter', () => {
    const problems = rhythmProblems(['それは大切ではないでしょうか。', 'むしろ自然ではないでしょうか。', '実は、そうなのです。']);
    assert.equal(problems.length, 1);
    assert.match(problems[0]!, /ではないでしょうか」が2回/);
  });

  test('beats: at most three, not first, not twice in a row', () => {
    assert.equal(isBeatMark('（間）'), true);
    assert.equal(isBeatMark('(間)'), true);
    assert.equal(isBeatMark('間をあける。'), false);
    assert.deepEqual(beatProblems(['文。', BEAT_MARK, '文。']), []);
    assert.equal(beatProblems([BEAT_MARK, '文。']).length, 1);
    assert.equal(beatProblems(['文。', BEAT_MARK, BEAT_MARK]).length, 1);
    assert.equal(beatProblems(['a。', BEAT_MARK, 'b。', BEAT_MARK, 'c。', BEAT_MARK, 'd。', BEAT_MARK]).length, 1);
  });

  test('chapterProblems ignores beat lines when measuring the chapter', () => {
    const sentences = ['玄関で靴を履いたまま、佐藤さんは五分も立っていました。', BEAT_MARK, 'なぜでしょう。'];
    const target = sentences.filter(s => !isBeatMark(s)).join('').length;
    assert.deepEqual(chapterProblems({ sentences, previous: [], targetChars: target }), []);
  });
});
