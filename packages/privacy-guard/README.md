# 宿主隐私配置

`new PrivacyGuardEngine({ configFile })` 启动时读取一次。安全页和后台健康检查调用 `getConfigHealth()` 重新检查磁盘。读取状态后再调用 `getConfig()` 获取对应的生效配置。脱敏请求使用内存配置，不逐条访问磁盘。

| 状态 | 含义 | 处理 |
| --- | --- | --- |
| `default` | 当前进程尚未见过配置文件 | 使用内置默认值，可首次保存 |
| `loaded` | 文件已通过校验 | 使用文件配置，可正常编辑 |
| `invalid` | 文本或字段损坏，包括重复字段、缺失词库或词条格式有误 | 保留内存配置，禁止覆盖 |
| `unreadable` | 读取失败，或此前见过的配置文件消失 | 保留内存配置，禁止覆盖 |

异常时 `ready` 为 `false`。冷启动没有上次有效配置可用时，聊天仍有内置防护，自定义词库可能未生效。请在宿主机修复权限或从可信备份恢复 `privacy-config.json`，保持文件权限 `0600`，再刷新安全页。主动清空词库时应明确保存 `lexicon: []`。不要把配置、词条或解析错误原文发进日志。

配置文件和 HTTP 保存请求都要求合法的 UTF-8 和 JSON。同一对象内的键名按解码后的文本判断是否重复，包括转义写法。不同词条可以各自使用相同的字段名。独立调用 `loadPrivacyConfigFile` 或开源脚本 `loadHostPrivacyLexicon` 时，已存在的文件无效会抛出 `PrivacyConfigError`。开源检查遇到此错误必须中止。

编辑器保存时用 `saveConfig(file, patch, revision)`，传入草稿创建时的版本。通过 `PUT /api/privacy/config` 替换已有文件的词库时，必须在 `If-Match` 中传入读取时的 `configHealth.revision`。首次创建文件可以省略。出现 `PRIVACY_CONFIG_CHANGED` 后重新获取配置并核对变更，不要自动重放旧草稿。

回归命令为 `npx vitest run packages/privacy-guard/test/config.test.ts packages/privacy-guard/test/engine.test.ts --reporter=dot`。覆盖首次缺省、启动与运行中损坏、敏感错误文本、词库恢复及旧版本覆盖。
