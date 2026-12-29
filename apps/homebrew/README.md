# 合己 heji Homebrew 发行（包名 pi-agent）

对客名称是「合己」（英文 heji）；命令行、Homebrew 配方与数据目录仍沿用 pi-agent，改名属于另一次带数据迁移的改动。

首发为 Apple Silicon Mac 的本机浏览器工作台。用户自行持有电脑、模型账号与数据；不接入维护者的线上实例。Homebrew 配方要求 macOS 15 或以上及 Node 24，具体系统支持以干净设备验收为准。初始化检查至少 16GiB 内存、40GB 可用空间和 Seatbelt。

## 当前状态

本目录复用原本机原型的配置向导和业务适配，新增 Homebrew 命令、实例锁与发行构建。只使用 Homebrew 分发。公开仓库与 Tap 未发布之前，下列安装步骤为目标流程，不代表已有公开下载。

## 安装与使用

维护者在公开仓库发布版本及配方后，用户执行（替换 OWNER/TAP 为实际发布名称）：

```sh
brew tap OWNER/TAP
brew install OWNER/TAP/pi-agent
brew services start pi-agent
pi-agent status
pi-agent open
```

向导帮助设置本机管理员密码、连接自己的模型账号并完成首次任务。模型调用可能产生供应商费用。Codex / Claude 为可选组件，按向导检查并由用户自己授权。

| 命令 | 行为 |
| --- | --- |
| `pi-agent --version` | 显示已安装的软件版本，不启动服务 |
| `pi-agent status` | 校验进程及本机服务身份；身份无法确认时显示 unverified 并返回退出码 2 |
| `pi-agent status --json` | 机器可读状态，输出不含启动令牌 |
| `pi-agent open` | 在默认浏览器打开已运行的实例；未运行时提示启动命令 |
| `pi-agent rollback` | 切回已安装的官方版，保留本地改动。服务已停止时在下次启动生效 |
| `pi-agent serve` | 前台运行服务，用于 Homebrew 或排障；不会自动打开浏览器 |

`open/status/serve/rollback` 可附加 `--data-parent /绝对目录`，用于独立测试实例。默认实例保存在 `~/Library/Application Support/pi-agent/instance/`；控制文件 `service.json` 含私密令牌，权限为 0600。服务仅监听 127.0.0.1，端口自动分配。不要分享控制文件、原始日志或实例备份。

服务生命周期由 `brew services start/stop/restart pi-agent` 管理，使用普通用户权限。第一阶段没有接入向导的自动启动开关；该开关不会创建额外 LaunchAgent。手机网页扫码配对已接入源码（走官方公共中继或自建中继，待官方 `/connect/` 入口发布与真机验收）；暂不支持 Linux 或公网直连。

Homebrew 服务日志位于其前缀下的 `var/log/pi-agent.log`。`status` 不输出启动令牌；无法确认身份时不要把实例视作已停服。

卸载软件前先停止服务；Formula 不删除实例数据。切换版本不会还原业务数据，升级前请先备份实例。

## 在本机改造合己

打开「设置 → 运行时与账户 → 改造合己」。第一次开启需要 Git 和网络，用官方锁文件安装开发工具。工作区、工具和构建都在实例目录的 `self-mod/` 下。公开源码随安装包提供，相同的资源从本机安装目录校验后复制。

点击「启动改造会话」会使用已连接的模型，可能产生费用。让它在独立工作区修改工作台界面或核心逻辑。安装向导、启动引导和官方依赖由安装包维护。检查改动后，回到交付队列选择「检查并启用」。这会提交工作区的改动，包括新增文件，请勿在里面存放凭据。通过检查的代码将以你的本机权限运行，可访问实例数据，只启用你信任的改动。

`brew upgrade` 后新版服务启动时，继续加载已启用的定制版。若服务仍运行旧版，可在会话空闲后执行 `brew services restart pi-agent`。兼容预演在本地完成，不调用模型。工具缓存不全时，需要手动联网补齐再预演。

| 选择 | 结果 |
| --- | --- |
| 升级并迁移 | 检查通过就切换。有冲突或检查失败时，可主动启动 AI 迁移会话，修复后重新检查 |
| 暂缓 | 保留当前版本和报告，重启后仍可继续 |
| 归档改动，改用新版官方版 | 把原提交保存为本地 Git 的 `archive/` 标签，再回到官方版 |

平时也可在设置中回退或恢复定制版。旧草稿可以搁置，文件及原会话会保留。

## 应用与数据

pi-agent 由若干个应用组成，分三类：

- **基础应用**：会话与运行时、群聊、记忆、产物、登录与设备、通知、设置与缓存、外部资源与用量，以及部署队列、诊断、错误统计。始终开启，不能关闭。
- **可选应用**：独立的功能，可以在「设置 → 应用」里开或关。**默认只开基础应用**，可选应用要自己打开。当前版本带的可选应用是「笔记、待办与日程」。关闭只是隐藏入口、拒绝请求、停掉后台任务，**不会删除任何数据**，重新打开后原样恢复。
- **私有应用**：只服务维护者个人的应用，不包含在发行包里。

数据和程序是分开的。程序在 Homebrew 前缀里，随升级替换；你的数据都在实例目录里，每个应用一个子目录：

```
~/Library/Application Support/pi-agent/instance/data/
  .data-layout          布局标记（apps = 每个应用一个子目录）
  apps/
    runtime-sessions/   会话与运行时的数据
    memory/             记忆
    notes/              笔记与待办（打开该应用后才有）
    …                   其余基础应用各自一个目录
```

- 备份：停止服务后复制整个实例目录即可；`apps/<应用>/` 可以单独备份或清理。
- 卸载软件不会删除实例目录，数据由你自己决定是否保留。
- 实例目录里的数据永远不会进入发行包或源码包；发行包由维护者在构建前运行「公开前扫描」，确认不含个人信息。

## 维护者构建

先安装固定锁文件的依赖，准备经过核验的 Pi npm 包、Node 24 配套 npm 包和图像库对应源码。构建不读取维护者的账号配置，不携带独立 Node 二进制。

```sh
npm ci --ignore-scripts
python3 scripts/prepare-homebrew-image-sources.py --output /tmp/pi-image-sources
node scripts/build-homebrew-release.mjs \
  --pi-source /absolute/pi-package \
  --npm-source /absolute/npm-package \
  --image-sources /tmp/pi-image-sources \
  --repository OWNER/REPOSITORY \
  --output dist/homebrew-release
```

`--repository` 必须明确指定。输出目录必须不存在。构建生成：

- `pi-agent-VERSION-macos-arm64.tar.gz`：可审查的程序载荷，不含用户数据。
- `pi-agent-VERSION-source.tar.gz`：本项目对应源码与固定锁文件。
- `pi-agent-VERSION-image-library-sources.tar.gz`：图像库对应源码、补丁、构建配方及收据。库版本（见 `source-receipt.json`）不变时，它放在按库版本固定的对应源码 Release 里供各版本共用，发行说明给出固定链接。
- `pi-agent.rb`：使用实际载荷 SHA256、固定版本 Release URL 的 Formula。
- `INSTALL.md`、`SHA256SUMS`。

源码包包含工作区源码、根依赖锁文件及公开版构建脚本，可按上述命令重新构建。`apps/homebrew/build-inputs.json` 固定 Pi 与 npm 的包名、版本；载荷的逐文件 SHA256 及依赖清单记录实际输入。外部准备的 Pi 依赖树仍需由维护者核验来源，构建器不会把版本号检查当成来源认证。Node 通过 Formula 的 `node@24` 单独安装；原生 npm 模块仅打包 darwin-arm64。

生成 Formula 使用 `opt` 稳定入口，并只在安装时替换 Node 路径。遵循 [Homebrew Formula 文档](https://docs.brew.sh/Formula-Cookbook)。不包含安装时访问维护者电脑、全局 npm 或自动导入登录态的步骤。

先验证测试、类型检查、实际构建和文件校验，再将同一版本的资源发布至 GitHub Release，最后将 `pi-agent.rb` 放到自建 Tap 的 `Formula/` 下。不要覆盖已发布的版本资源。构建器不会自动建仓、上传或更新线上实例。

## 验收边界

本机命令和结构烟测不能代替干净 Mac 的 Homebrew 安装、后台服务重启、真实模型任务或跨版本升级验收。执行记录见 ACCEPTANCE.md。正式发布前必须补齐未验证项。

## 来源与许可证

向导、本机服务和核心打包适配源自会话 rt-141635bd18a644d5 的 macOS 本机原型，迁移后由本目录维护；应用打包与磁盘映像逻辑不纳入本渠道。自有代码沿用该原型的 MIT LICENSE，第三方依赖保持各自许可。图像库的对应源码必须与载荷在同一仓库的发行渠道免费提供：随发行放进同一 Release，或放进按库版本固定的对应源码 Release 并在发行说明里给出链接。
