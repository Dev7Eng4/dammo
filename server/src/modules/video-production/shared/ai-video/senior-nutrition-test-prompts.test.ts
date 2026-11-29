import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildSeniorNutritionCharacterPrompt,
  buildSeniorNutritionScenePrompt,
  isSeniorNutritionTestNiche,
  SENIOR_NUTRITION_TEST_CHARACTER_STYLE,
  SENIOR_NUTRITION_TEST_SCENE_STYLE,
  seniorNutritionSceneCharactersJson,
} from './senior-nutrition-test-prompts.js';

// TODO(dynamic): delete with senior-nutrition-test-prompts.ts.
describe('senior nutrition test prompts', () => {
  test('matches only the senior nutrition niche id', () => {
    assert.equal(isSeniorNutritionTestNiche('3b5a9d49-8834-4bae-aa97-427ed9f04828'), true);
    assert.equal(isSeniorNutritionTestNiche('all'), false);
    assert.equal(isSeniorNutritionTestNiche(undefined), false);
  });

  test('character prompt carries niche, style and transcript with no unfilled placeholders', () => {
    const prompt = buildSeniorNutritionCharacterPrompt('[TRANSCRIPT]', 'MY NICHE');
    assert.ok(prompt.includes('MY NICHE') && prompt.includes('[TRANSCRIPT]'));
    assert.ok(prompt.includes(SENIOR_NUTRITION_TEST_CHARACTER_STYLE));
    assert.ok(prompt.includes('`base_identity`'));
    assert.equal(prompt.includes('${'), false);
  });

  test('scene prompt passes only id, name and base_identity of each character', () => {
    const charactersJson = seniorNutritionSceneCharactersJson([
      { id: 'a', name: 'A', baseIdentity: 'Mrs. A, 68', description: 'ignored', },
    ]);
    assert.equal(charactersJson, '[{"id":"a","name":"A","base_identity":"Mrs. A, 68"}]');
    const prompt = buildSeniorNutritionScenePrompt('[T]', 'MY NICHE', 8, charactersJson);
    assert.ok(prompt.includes(`"characters": ${charactersJson}`));
    assert.ok(prompt.includes('"minDuration": 4') && prompt.includes('"maxDuration": 8'));
    assert.ok(prompt.includes(SENIOR_NUTRITION_TEST_SCENE_STYLE));
    assert.equal(prompt.includes('${'), false);
  });
});
