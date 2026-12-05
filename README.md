# 脉络 · 看山手记

![脉络参赛封面](脉络-参赛封面.jpg)

脉络把散落在热榜、文章、视频和评论里的线索组织成可追踪的事件专题。读者在星图中发现专题，沿时间线切换阶段，在深挖模式里对照不同来源。

[打开参赛作品](https://extended-thrush-d6fkwu8dbc413674-1318293405.ap-shanghai.app.tcloudbase.com/mailuo)

星图和专题页右上角均可使用知乎登录。登录后可关注专题、查看进展提醒，也可在右上角退出登录。

## 从哪里读代码

| 环节 | 入口 | 职责 |
| --- | --- | --- |
| 云函数 | [cloud.js](hotspot/cloud.js) | 处理 HTTP 请求、专题查询、节点助手和后台任务 |
| 发现与采集 | [live.js](hotspot/live.js)、[research.js](hotspot/research.js) | 获取榜单快照、规划检索、保存专题档案 |
| 材料与评论 | [evidence.js](hotspot/evidence.js)、[comment-sources.js](hotspot/comment-sources.js)、[attitudes.js](hotspot/attitudes.js) | 筛选来源、关联原评、识别态度 |
| 事件与解析 | [phases.js](hotspot/phases.js)、[reader-guide.js](hotspot/reader-guide.js) | 合并事件节点，生成与节点材料对应的争点、问题及解读 |
| 更新队列 | [update-queue.js](hotspot/update-queue.js) | 按专题和阶段记录任务，失败后重试 |
| 阅读界面 | [discover.html](hotspot/discover.html)、[explorer.html](hotspot/explorer.html) | 星图、时间线、探索和深挖模式 |
| 账号和消息 | [follows.js](hotspot/follows.js)、[inbox.html](hotspot/inbox.html) | 知乎授权回调、关注关系与进展提醒，真实登录依赖赛事应用凭证 |
| 早期采集工具 | [backend](backend/README.md) | Python 离线采集及 SQLite 只读查询 |

## 本地验收

准备 Python 3.10+ 和 Node.js（CI 使用 Node.js 20），在仓库根目录执行：

    python scripts/check.py

检查包含 Python 源码解析、云函数打包、包内 JavaScript 语法检查，以及离线冒烟测试。测试从解压后的代码包启动函数入口，用模拟存储验证空目录星图，用模拟事件验证关注提醒；无需密钥。测试生成的部署包位于 dist/mailuo.zip。单独打包可以执行 python scripts/build.py。

## 部署配置

使用支持 fetch 的 Node.js CloudBase 事件云函数，入口为 index.main。将 /mailuo 的 HTTPS 路由指向该函数。环境变量清单见 [.env.example](.env.example)，配置值通过云函数环境变量注入。

- MAILUO_COS_HOST：项目私有 COS 存储桶的主机名，形式为 bucket-appid.cos.region.myqcloud.com。函数执行角色需要相应对象的读写权限。
- ZHIHU_ACCESS_SECRET：知乎搜索与开放平台数据调用凭证。
- DEEPSEEK_API_KEY 和 ANALYSIS_MODEL：服务端分析与节点助手使用的模型配置。
- ZHIHU_OAUTH_APP_ID、ZHIHU_OAUTH_APP_KEY、ZHIHU_OAUTH_REDIRECT_URI：启用登录时填写。当前部署以作品首页的完整 HTTPS 地址作为回调，路径为 `/mailuo`，没有查询参数或末尾斜杠。请在知乎赛事后台登记同一地址。
- 云端定时入口识别 mailuo-live-refresh 和 mailuo-update-queue 两个触发器名称。部署时按项目检索配额设置触发周期。

公开构建从空数据开始。生产档案、原始评论快照、账号会话和历史展示页由运行环境管理。上线前先在独立环境验证同一触发器重复执行、回调授权以及真实检索的额度和返回值。

## 变更流程

修改源码后运行本地验收，通过后提交到分支；合并前复核 CI 和涉及的用户路径。发布使用经验证的 ZIP，并保存上一版代码包。HTML 中使用的刘看山形象来自赛事素材，素材的使用范围以赛事授权为准。
