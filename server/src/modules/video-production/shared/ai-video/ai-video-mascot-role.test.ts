import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  CLUSTER_VISUAL_PLANS,
  PSY_CLUSTERS,
  clusterIdFromNiche,
  clusterRemakeVisualNote,
  clusterVisualPlan,
} from '../../../brains/psy-clusters.js';
import { findHostMascotShareIssue, hostMascotCharacter, withHostMascotCharacter } from './ai-video-mascot-role.js';
import { FALLBACK_MASCOT_PROFILE } from './ai-video-mascot-profile.js';

describe('cluster visual plan', () => {
  test('every cluster has a plan', () => {
    for (const cluster of PSY_CLUSTERS) assert.equal(CLUSTER_VISUAL_PLANS[cluster.id].cluster, cluster.id);
  });

  test('niche ids map to clusters', () => {
    assert.equal(clusterIdFromNiche('ja-psy-k1'), 'K1');
    assert.equal(clusterIdFromNiche('ja-psy-k11'), 'K11');
    assert.equal(clusterIdFromNiche('k9'), 'K9');
    assert.equal(clusterIdFromNiche('ja-psy-k12'), null);
    assert.equal(clusterIdFromNiche('senior-nutrition'), null);
    assert.equal(clusterVisualPlan(undefined), null);
  });

  test('people clusters host the mascot, feeling clusters lead with it', () => {
    assert.equal(clusterVisualPlan('ja-psy-k1')?.mascotRole, 'host');
    assert.equal(clusterVisualPlan('ja-psy-k7')?.mascotRole, 'rare');
    assert.equal(clusterVisualPlan('ja-psy-k10')?.mascotRole, 'lead');
  });

  test('remake note follows who the pictures show', () => {
    assert.match(clusterRemakeVisualNote('ja-psy-k9'), /real faces/);
    assert.match(clusterRemakeVisualNote('ja-psy-k2'), /mascot/);
    assert.equal(clusterRemakeVisualNote('other-niche'), '');
  });
});

describe('host mascot in the cast', () => {
  test('the mascot replaces an LLM-designed "mascot" and goes first', () => {
    const mascot = hostMascotCharacter(FALLBACK_MASCOT_PROFILE, 'host', 'ja-psy-k1');
    const cast = withHostMascotCharacter(
      [
        { id: 'sato', name: 'Sato', description: 'man, 65', prompt: 'p' },
        { id: 'mascot', name: 'narrator', description: 'x', prompt: 'p' },
      ],
      mascot,
    );
    assert.deepEqual(cast.map(c => c.id), ['mascot', 'sato']);
    assert.match(cast[0]!.description, /NOT a person in the story/);
    assert.ok(cast[0]!.description.includes(FALLBACK_MASCOT_PROFILE.identityPhrase));
  });

  test('share check flags a host mascot in too many scenes', () => {
    const scenes = (withMascot: number, total: number) =>
      Array.from({ length: total }, (_, i) => ({ references: i < withMascot ? ['mascot', 'sato'] : ['sato'] }));
    assert.equal(findHostMascotShareIssue(scenes(3, 12), 'host'), null);
    assert.match(findHostMascotShareIssue(scenes(6, 12), 'host') ?? '', /6\/12/);
    assert.match(findHostMascotShareIssue(scenes(3, 12), 'rare') ?? '', /rare/);
    assert.equal(findHostMascotShareIssue(scenes(4, 6), 'host'), null, 'too few scenes to judge');
    assert.equal(
      findHostMascotShareIssue([{ type: 'title', references: [] }, ...scenes(2, 10)], 'host'),
      null,
      'title cards do not count',
    );
  });
});
