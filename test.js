import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { StoryBurstEngine, apply, normalizeConfig } from './index.js';

const minute = 60_000;
const now = new Date(2026, 0, 1, 12).getTime();
const opening = { kind: 'daystory', body: '在旧书里看到一张票根' };

function fixture(t, config = {}) {
  const stateDir = mkdtempSync(join(tmpdir(), 'dsh-story-burst-test-'));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  return new StoryBurstEngine({ ...config, stateDir });
}

test('apply provides the same engine that it returns', t => {
  const { config } = fixture(t);
  const services = new Map();
  const engine = apply({ provide: (key, service) => services.set(key, service) }, config);
  assert.equal(services.get('storyBurst'), engine);
});

test('default chat sequence sends three beats and counts only confirmed follow-ups', t => {
  const engine = fixture(t);
  const first = engine.onChatProactiveSent('room', opening, now);
  assert.equal(first.beat, 1);
  assert.match(engine.buildChatBurstPrompt('room', '', now + 2 * minute), /第 2 拍/);
  assert.equal(engine.getChatBurst('room', now + 2 * minute).beat, 1);
  const followup = { _burstStep: 1, _burstId: first.id };
  const second = engine.onChatProactiveSent('room', followup, now + 2 * minute);
  assert.equal(second.beat, 2);
  assert.equal(second.until, first.until);
  assert.equal(engine.onChatProactiveSent('room', followup, now + 2 * minute), null);
  assert.match(engine.buildChatBurstPrompt('room', '', now + 4 * minute), /第 3 拍/);
  engine.onChatProactiveSent('room', { _burstStep: 2, _burstId: first.id }, now + 4 * minute);
  assert.equal(engine.buildChatBurstPrompt('room', '', now + 5 * minute), null);
});

test('a one-follow-up configuration makes the second beat the ending', t => {
  const engine = fixture(t, { chatMode: { maxBeats: 1 } });
  engine.onChatProactiveSent('room', opening, now);
  assert.match(engine.buildChatBurstPrompt('room', '', now + 2 * minute), /第 2 拍.*[\s\S]*然后收住/u);
  engine.onChatProactiveSent('room', { _burstStep: 1 }, now + 2 * minute);
  assert.equal(engine.getChatBurst('room', now + 2 * minute), null);
});

test('a user reply interrupts this chat and a late callback cannot advance a new story', t => {
  const engine = fixture(t);
  const first = engine.onChatProactiveSent('room', opening, now);
  engine.onChatProactiveSent('other', opening, now);
  engine.onUserMessage('room', '那后来呢？', now + minute);
  assert.equal(engine.getChatBurst('room', now + minute), null);
  const next = engine.onChatProactiveSent('room', opening, now + minute);
  const stale = { ...opening, _burstStep: 1, _burstId: first.id };
  assert.equal(engine.onChatProactiveSent('room', stale, now + 2 * minute), null);
  assert.equal(engine.getChatBurst('room', now + 2 * minute).id, next.id);
  assert.equal(engine.getChatBurst('room', now + 2 * minute).beat, 1);
  assert.equal(engine.cancelChatBurst('room', first.id), false);
  assert.equal(engine.cancelChatBurst('room', next.id), true);
  assert.ok(engine.getChatBurst('other', now + 2 * minute));
});

test('prompt generation and delayed acknowledgement both reject an expired burst', t => {
  const engine = fixture(t);
  const first = engine.onChatProactiveSent('room', opening, now);
  assert.equal(engine.nextChatDelayMs('room', first.until - 3 * minute, () => 0.99) < 3 * minute, true);
  assert.equal(engine.buildChatBurstPrompt('room', '', first.until), null);
  assert.equal(engine.onChatProactiveSent('room', { ...opening, _burstStep: 1, _burstId: first.id }, first.until + 1), null);
  assert.equal(engine.shouldContinueUnfinishedTalk({ text: '还在嘛', at: now + 1 }, now), false);
});

test('quiet hours, goodnight, daily cap and ignored streak keep independent reasons', t => {
  const engine = fixture(t, { quietHours: [23, 8], dailyCap: 2 });
  assert.equal(engine.isAllowedNow(new Date(2026, 0, 1, 23).getTime()).reason, 'quiet-hours');
  assert.equal(engine.isAllowedNow(now, { goodnightActive: true }).reason, 'goodnight-silence');
  assert.equal(engine.isAllowedNow(now, { todayCount: 2 }).reason, 'daily-cap-reached');
  assert.equal(engine.isAllowedNow(now, { ignoredStreak: 2 }).reason, 'max-ignored-streak');
  assert.equal(engine.isAllowedNow(now).ok, true);
});

test('work restores pending steps and requires an explicit resume by default', t => {
  const engine = fixture(t, { workMode: { maxAutoSteps: 1 } });
  engine.registerWorkTask('work:demo', { title: '整理资料', todoItems: ['检查', '归档'] }, now);
  assert.equal(engine.resolveMode('work:demo'), 'work');
  assert.match(engine.buildWorkContinuationPrompt('work:demo'), /检查/);
  const paused = engine.advanceWorkStep('work:demo', { completedItem: '检查', summary: '已核对' }, now + 20_000);
  assert.equal(paused.status, 'paused_for_user');
  const restored = new StoryBurstEngine(engine.config);
  assert.equal(restored.nextWorkDelayMs('work:demo'), null);
  restored.onUserMessage('work:demo', '今天到这里', now + 30_000);
  assert.equal(restored.buildWorkContinuationPrompt('work:demo'), null);
  assert.equal(restored.resumeWorkTask('work:demo', now + 40_000).status, 'in_progress');
  assert.match(restored.buildWorkContinuationPrompt('work:demo'), /归档/);
  assert.equal(restored.advanceWorkStep('work:demo', { completedItem: '检查' }), null);
  assert.equal(restored.advanceWorkStep('work:demo', { completedItem: '归档' }).status, 'completed');
  assert.equal(restored.nextWorkDelayMs('work:demo'), null);
  const checkpoint = join(engine.config.stateDir, 'work-checkpoints.json');
  if (process.platform !== 'win32') assert.equal(lstatSync(checkpoint).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(engine.config.stateDir), ['work-checkpoints.json']);
});

test('a task that failed pauses until deliberately resumed', t => {
  const engine = fixture(t);
  engine.registerWorkTask('work:demo', { todoItems: ['核对'] }, now);
  const failed = engine.advanceWorkStep('work:demo', { error: '测试错误' });
  assert.equal(failed.status, 'paused_on_error');
  assert.equal(engine.nextWorkDelayMs('work:demo'), null);
  engine.resumeWorkTask('work:demo');
  assert.match(engine.buildWorkContinuationPrompt('work:demo'), /核对/);
});

test('failed persistence is observable and temporary files are cleaned up', t => {
  const engine = fixture(t);
  mkdirSync(join(engine.config.stateDir, 'work-checkpoints.json'));
  engine.registerWorkTask('work:demo', { todoItems: ['核对'] }, now);
  assert.ok(engine.checkpointError);
  assert.deepEqual(readdirSync(engine.config.stateDir), ['work-checkpoints.json']);
});

test('invalid numeric configuration falls back without introducing NaN', () => {
  const config = normalizeConfig({ dailyCap: 'nope', quietHours: [-1, 29],
    chatMode: { maxBeats: Infinity, burstGapMinutes: [0, 'bad'] },
    workMode: { maxAutoSteps: '2.9' } });
  assert.equal(config.dailyCap, 12);
  assert.deepEqual(config.quietHours, [0, 24]);
  assert.deepEqual(config.chatMode.burstGapMinutes, [0, 5]);
  assert.equal(config.chatMode.maxBeats, 2);
  assert.equal(config.workMode.maxAutoSteps, 2);
});
