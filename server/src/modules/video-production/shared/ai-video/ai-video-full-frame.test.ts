import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findSubtitleSpace, stripSubtitleSpace } from './ai-video-full-frame.js';
import { tryParseAiVideoSceneResponse } from './ai-video-scene-response.js';

describe('full-frame scene prompts', () => {
  test('drops the clauses that ask for room for subtitles', () => {
    const cases: Array<[string, string]> = [
      [
        'a man on a sofa, soft light, calm hopeful dignified mood, generous empty space in the lower third, 16:9, no text',
        'a man on a sofa, soft light, calm hopeful dignified mood, 16:9, no text',
      ],
      ['one clear action, generous empty space in the upper or lower third for subtitles, 16:9', 'one clear action, 16:9'],
      ['Calm, fable-like mood, plenty of open space in the lower third of the image. No text.', 'Calm, fable-like mood. No text.'],
      ['a canyon, calm negative space in the lower third. [STYLE BLOCK]', 'a canyon. [STYLE BLOCK]'],
      ['a shop, plenty of empty floor space in the lower third of the frame.', 'a shop.'],
      ['centered, 16:9 composition with about 18 percent empty space kept at the bottom for subtitles. No text', 'centered. No text'],
      ['a desk, copy space, warm light', 'a desk, warm light'],
      ['a lamp, bottom third kept clear, warm', 'a lamp, warm'],
    ];
    for (const [input, expected] of cases) assert.equal(stripSubtitleSpace(input), expected, input);
  });

  test('keeps empty space that is composition, and the full-frame rule itself', () => {
    const kept = [
      'Wide shot, the characters on the left and right thirds with empty space between them. [STYLE BLOCK]',
      'Wide shot with empty space above both figures.',
      'Medium shot with generous empty space on both sides.',
      'Plain flat deep navy-charcoal background with lots of empty space.',
      'calm mood, the scene fills the whole frame edge to edge with no blank band, border or empty strip, 16:9',
      'a man on a sofa, full-frame composition filling the image edge to edge, no text, no captions',
      'the illustration fills the entire frame edge to edge with no blank band or empty border at the bottom',
      'never leave empty space for subtitles at the bottom',
    ];
    for (const prompt of kept) {
      assert.deepEqual(findSubtitleSpace(prompt), [], prompt);
      assert.equal(stripSubtitleSpace(prompt), prompt);
    }
  });

  test('scenes read from the LLM come back without the clause', () => {
    const parsed = tryParseAiVideoSceneResponse({
      content: JSON.stringify([
        { startTime: '00:00:00,000', endTime: '00:00:05,000', prompt: 'an old man reading, generous empty space in the lower third, 16:9' },
      ]),
      codeBlocks: [],
    } as never);
    assert.equal(parsed?.[0]?.prompt, 'an old man reading, 16:9');
  });
});
