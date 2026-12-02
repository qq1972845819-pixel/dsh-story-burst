import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';

const stateDir = mkdtempSync(join(tmpdir(), 'dsh-story-burst-demo-'));
try {
  // Stand-in for DSH's service registry, clock, model and delivery.
  // It runs offline, without publishing any chat or running a user's task.
  const services = new Map();
  apply({ provide: (key, service) => services.set(key, service) }, { stateDir });
  const engine = services.get('storyBurst');
  let now = new Date(2026, 0, 1, 12).getTime();
  const sessionKey = 'chat:demo';
  const delivered = ['我在旧书里看到一张票根。', '票根背面写了句「下次把结局看完」。', '这本书的结局看来还欠人一次。'];
  console.log('首拍已送达', delivered[0]);
  engine.onChatProactiveSent(sessionKey, {
    kind: 'discovery', body: '在旧书里看到一张票根，背面写了下次把结局看完。',
  }, now);
  for (let beat = 1; beat < delivered.length; beat++) {
    const scheduled = engine.getChatBurst(sessionKey, now);
    now += engine.nextChatDelayMs(sessionKey, now, () => 0);
    const current = engine.getChatBurst(sessionKey, now);
    if (!current || current.id !== scheduled.id || current.beat !== scheduled.beat || !engine.isAllowedNow(now).ok) break;
    const prompt = engine.buildChatBurstPrompt(sessionKey, delivered[beat - 1], now);
    if (!prompt) break;
    console.log('模拟生成并确认送达', delivered[beat]);
    engine.onChatProactiveSent(sessionKey, { _burstStep: current.beat, _burstId: current.id }, now);
  }
  console.log('还有追发', Boolean(engine.getChatBurst(sessionKey, now)));

  const workKey = 'work:demo';
  engine.registerWorkTask(workKey, { title: '整理插件', todoItems: ['检查说明', '运行回归测试'] }, now);
  if (engine.nextWorkDelayMs(workKey) !== null) {
    console.log('\n' + engine.buildWorkContinuationPrompt(workKey));
    engine.advanceWorkStep(workKey, { completedItem: '检查说明', summary: '已核对依赖和本地运行方式' }, now);
  }
  console.log('\n余下的一步');
  console.log(engine.buildWorkContinuationPrompt(workKey));
} finally {
  rmSync(stateDir, { recursive: true, force: true });
}
