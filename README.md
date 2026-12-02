# dsh-story-burst

DSH 宿主可接入的一组续接机制。聊天模式可以把同一件有素材的小事分几次自然讲完。工作模式保存待办和上一步进展，宿主恢复会话后可以接着推进。

**当前版本为 v0.2.1 开发预览。** 插件导出 `StoryBurstEngine`，也可以通过 `apply(ctx, config)` 向提供 `ctx.provide` 的宿主注册 `storyBurst` 服务。计时、模型调用、消息出站和实际工具运行由接入方管理。

## 本地试用

需要 Node.js 20 或更新版本。无需安装依赖或配置模型。

```bash
npm test
npm run demo
```

演示使用合成资料，在本地跑完一次三拍聊天和一个两步工作任务。示例文件为 [examples/host.mjs](examples/host.mjs)。配置模板为 [cordis.patch.yml](cordis.patch.yml)，请按实际宿主的插件加载规则填写路径。

## 聊天模式

| 宿主事件 | 调用方式 |
| --- | --- |
| 第一条主动消息已送达 | 调用 `onChatProactiveSent(key, { kind, title, body }, now)`，记录这次故事。 |
| 准备安排下一拍 | 调用 `getChatBurst(key, now)` 保存该故事的 `id` 和当前 `beat`，再用 `nextChatDelayMs(key, now)` 获取等待时间。没有故事时，该方法返回普通闲聊的间隔。 |
| 计时结束 | 重新读取 `getChatBurst`，确认 `id`、`beat` 未变，并用 `isAllowedNow(now, sessionState)` 检查免打扰、晚安和额度。然后用 `buildChatBurstPrompt(key, lastSentText, now)` 生成下一拍提示。 |
| 发送前 | 再读一次故事，用户回复、故事到期或故事已换时放弃本次迟到的结果。模型返回 `[[SKIP]]` 时调用 `cancelChatBurst(key, snapshot.id)` 结束本次故事。 |
| 下一拍确认送达 | 调用 `onChatProactiveSent(key, { _burstId: snapshot.id, _burstStep: snapshot.beat }, now)`。同一拍的重复回执不会推进两次。 |
| 用户有真实新消息 | 调用 `onUserMessage(key, text, now)`。默认结束当前故事。宿主可以同时取消尚在进行的生成。 |

默认 `maxBeats: 2` 表示首条消息之后最多追发两拍，共三拍。一次故事默认最多持续 18 分钟。首拍之后的间隔默认 2～5 分钟。每日额度、晚安状态和连续未回复次数来自宿主。普通主动开口和聊天中的紧接回复仍由宿主负责。

`shouldContinueUnfinishedTalk(message, now)` 提供近期话头的启发式判断。宿主应在确认该话头**确实尚未回复**之后调用它。

## 工作模式

1. 由宿主把用户当前委托的目标和下一步登记到 `registerWorkTask(key, { title, goal, todoItems }, now)`。
2. 调用 `nextWorkDelayMs(key)`。返回 `null` 表示当前不应继续。时间到后，读取 `buildWorkContinuationPrompt(key)`，用现有会话和现有工具权限推进一步。
3. 该步执行完，再传入 `advanceWorkStep(key, { completedItem, summary, error, done }, now)`。遇错或达到配置的无人值守步数会暂停，所有待办完成后收尾。
4. 宿主确认可以继续时调用 `resumeWorkTask(key, now)`。若需要兼容 v0.2.0 的行为，可以配置 `workMode.resumeOnUserReply: true`，允许任意用户回复恢复因步数上限暂停的任务。

默认使用 `DSH_HOME/state/story-burst/` 保存工作检查点。未设 `DSH_HOME` 时使用当前目录的 `.dsh-story-burst/`。原先使用 `/opt/dsh-home/state/story-burst/` 的部署可显式保留原路径。进度由一个宿主进程管理。文件内包含任务内容与摘要，请放在本机状态目录。应用可以通过实例的 `checkpointError` 检查最近一次写入是否失败。

## v0.2.1 更新

- 修复三拍连发在第二拍提前结束的问题。
- 生成前复查完整故事窗口，回执带故事编号和拍数，用户打断后迟到的回执不再继续推进。
- 工作检查点改为原子替换，默认由宿主显式恢复暂停任务。
- 提供无外部依赖的接入演示和回归测试。

[MIT License](LICENSE)
