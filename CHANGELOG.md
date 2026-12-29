# Changelog

## v1.2.10（2026-12-29）

### 修复

- **补计未单独挂接到工作区的子智能体用量** —— 按父会话归属入账，父会话汇总包含子智能体自己的调用，继承的历史不重复计入。
- **修正 Token 总量与缓存命中率** —— 推理已包含在输出中，总量不再重复相加；缓存命中率以全部输入（含缓存读写）为分母。

### Fixes

- **Count subagents without their own workspace membership** — attribute their usage to the parent workspace and include their own calls in the parent session summary, without recounting inherited history.
- **Correct processed token totals and cache hit rates** — reasoning is already included in output; the cache hit rate denominator includes uncached input and both cache reads and writes.

## v1.2.9（2026-12-27）

### 改进

- **模型用量明细支持按模型厂商查看** —— 同一厂商的模型跨供应商汇总，表格、图表和 CSV 同步按厂商展示。
- **热力图按 2,500 万 Token 分档** —— 当天处理量达到 2,500 万、5,000 万、7,500 万时颜色逐级加深，超过 1 亿仍显示最深色。
- **支持 DSH 0.4.0-rc.1** —— 已验证会话用量、工作区归属、账本保存和分叉去重，不增加 DSH 版本门槛。

### 修复

- **恢复 DSH 0.4.0-alpha.2 的用量统计** —— 升级宿主后插件可正常启动，已有会话和新用量按工作区的实际成员归属统计。

### Improvements

- **Group model usage by model vendor** — see each developer’s combined usage across service providers in the table, chart, and CSV export.
- **Heatmap shades advance in 25M-token bands** — colors deepen at 25M, 50M, and 75M processed tokens per day, with the darkest shade retained above 100M.
- **Support for DSH 0.4.0-rc.1** — verified session usage, workspace membership, ledger persistence, and fork deduplication without adding a DSH version restriction.

### Fixes

- **Restore usage tracking on DSH 0.4.0-alpha.2** — the plugin starts after the host upgrade, and historical and new usage follow each session’s actual workspace membership.

## v1.2.8（2026-12-21）

### 改进

- **热力图图例与时间档位收进标题行** —— 颜色图例在左、时间档位在右，工作区标签独占下方空间；窄屏时控件自动换行。
- **热力图按每天的总处理 Token 数着色** —— 不再按回合数分档；用量达到 1、100 万、1,000 万、1 亿 Token 时颜色逐档加深，悬停可查看当天精确总量。
- **支持 DSH 0.3.0-rc.4** —— 已验证会话用量统计、分叉会话和账本保存，仍不限制 DSH 版本。

### 修复

- **价格同步失败不再重写整份目录** —— 仅错误或尝试时间变化时只保存轻量的同步记录，保留已存价格与重试间隔；同步时只有价格内容变化或轻量记录保存失败需要回退，才重写整份目录。
- **分叉会话不再重复计入父会话的用量** —— 分叉会话和继承历史的子代理只统计自身新增的 Token、调用、回合和费用。重新扫描时会纠正仍可读取源日志的旧记录。

### Improvements

- **Heatmap legend and time spans move into the title row** — the color legend sits on the left and the time spans on the right, leaving the space below to workspace labels; controls wrap on narrow screens.
- **The heatmap shades each day by its total processed tokens** — turns no longer determine the shade. Colors deepen at 1, 1M, 10M and 100M tokens; hover to see the exact daily total.
- **Support for DSH 0.3.0-rc.4** — verified session usage, forks and ledger persistence without adding a DSH version restriction.

### Fixes

- **Failed price syncs no longer rewrite the full catalog** — error-only or attempt-only updates save a lightweight sync record instead, preserving saved prices and retry cooldowns; during sync the full catalog is rewritten only when prices change or a failed lightweight save needs a full-state fallback.
- **Forked sessions no longer double-count parent usage** — forks and subagents that inherit history count only their own tokens, calls, turns and costs. A rescan corrects existing records when the source logs are still available.

## v1.2.7（2026-12-14）

### 新功能

- **不再设置 DSH 版本准入门槛** —— 插件不声明 `engines.dsh` 或 DSH 对等依赖，由宿主默认放行；实际兼容性以测试记录为准，避免可用版本被版本范围拦截。
- **新增会话用量面板** —— 查看当前会话的总 Token、缓存命中率和模型用量；悬停或聚焦 Token 分布条可查看各类占比，模型带品牌图标并默认展示用量最高的 3 个，其余可展开。
- **每个模型显示缓存命中率和相对用量** —— 命中率与 Token 并列显示，下方绿色用量线以本会话用量最高的模型为满线，其余按用量比例缩短。

### Features

- **No DSH version admission gate** — the plugin declares neither `engines.dsh` nor DSH peer dependencies, leaving admission to the host default; actual compatibility is backed by test records, so usable versions are not blocked by a version range.
- **New session usage panel** — see the current session's total tokens, cache hit rate, and usage by model. Hover or focus the token bar for a category breakdown; models have brand icons, with the top three shown by default and the rest expandable.
- **Per-model cache hit rate and relative usage** — each model shows its hit rate beside its token count, with a green usage line below sized against the session's highest-usage model.

## v1.2.6（2026-11-30）

### 修复

- **左侧边栏顶部栏不再悬在内容中间** —— 修正滚动后的吸顶位置，保留窗口标题栏避让。

### Fixes

- **The left-sidebar toolbar stays at the top while scrolling** — correct its sticky offset while preserving window title-bar clearance.

## v1.2.5（2026-11-30）
### 新功能

- **用量统计可放在左侧边栏** —— 「显示位置」可选底侧边栏、左侧边栏或均显示，刷新后保留选择。
- **支持 DSH 0.2.2-rc.5** —— 新增此精确版本的兼容声明，保留原有版本支持。
- **DeepSeek 余额币种跟随语言** —— 中文显示人民币，其他七种语言显示美元；优先使用账户返回的对应币种，缺少时按参考汇率换算，汇率不可用时保留原币种并提示。
- **估算成本可选择人民币或美元显示** —— 在成本设置中切换，选择保存在本机；人民币金额为已计算美元金额乘以参考汇率，仅影响显示，模型单价和已存账本成本仍使用美元。
### 修复

- **请求日志 CSV 不再静默截断于 10,000 条** —— 读取到分页结束；游标异常或数据版本变化时明确报错，避免下载不完整文件。
- **价格与工作区别名按实际存储结果回执** —— 写入失败会提示重试，保留编辑内容；已在当前进程应用但尚未保存时明确说明，同值也能重试。
- **账户切换后余额不再沿用旧账户缓存** —— 同一凭据引用换密钥也会失效，较早请求的响应不会覆盖新请求的缓存；读取失败会退出等待状态。
- **归档最终删除与同条记录的新写入串行执行** —— 面板、命令行归档与运行时写入共用逐记录跨进程锁；仍存活的本机进程持有维护锁时不再按锁龄抢占。
- **冷归档临时读取失败后可重试** —— 同月并发读取合并，缺少索引的月份恢复后仍会参与跨月较新记录比较。
- **归档发布中断后重试不会漏掉新增记录** —— 重试会先重建完整 keys 索引，再删除热副本，避免旧索引掩盖已经写入冷文件的记录。
- **命令行归档失败返回失败退出码** —— 全部读取或发布失败时明确输出错误，混合结果仍保留已成功归档的统计。
- **时间说明与现有日历一致** —— 自定义范围去除固定 UTC 后缀，中文峰谷时段说明与北京时间编辑规则一致。
- **会话发现失败后继续重试** —— 工作区或会话暂时读取失败时保留重试，恢复后补齐可读取的用量。
- **价格规则切换语言后保持原始时间** —— 未编辑的生效时刻原样保留，仅改费率时保留其他已有规则。
- **历史成本更新失败可重试** —— 配置已保存但历史费用尚未更新完成时明确提示，重试不会重复累计费用。
- **关闭再打开面板后，旧请求不再回写** —— 旧页面的重试、响应和等待状态不会覆盖新页面。
- **用量接口遵循 DSH 的登录与访问限制** —— 远程请求经过宿主访问校验，卸载插件时清理接口。
### 优化

- **浅色与深色使用一致的数据颜色** —— 趋势图、圆环图、估算成本和缓存命中率的彩色逐项对齐，提示框文字继续跟随主题。
- **图标与文字含义一致** —— 用量统计、模型、供应商、数据维护、预览和调用次数等改用对应含义的图标。
- **价格与汇率自动同步默认开启** —— 未配置时首次立即同步，此后每 6 小时更新；失败后按周期重试，点击「立即同步」可同时更新价格与汇率，已保存的关闭设置保持不变。
### Features

- **Usage Statistics can appear in the left sidebar** — choose Bottom Sidebar, Left Sidebar, or Show in Both under Display Location; the preference survives a refresh.
- **DSH 0.2.2-rc.5 is supported** — compatibility now includes this exact version while retaining support for the existing versions.
- **DeepSeek balance currency follows the interface language** — Chinese shows CNY and the other seven languages show USD; the matching account currency takes priority, otherwise a reference rate is used. If the rate is unavailable, the original currency is kept with a notice.
- **Estimated costs can be displayed in CNY or USD** — choose a currency in cost settings; the preference is saved on this machine. CNY is the already-calculated USD amount multiplied by the reference rate for display only; model prices and stored ledger costs remain in USD.
### Fixes

- **Request-log CSV exports no longer stop silently at 10,000 rows** — pagination runs to completion; invalid cursors or a changed data revision report an error instead of downloading a partial file.
- **Price and workspace-alias saves report the actual storage result** — failures keep edits available for retry, including an unchanged value; settings applied only in the current process are identified explicitly.
- **Balance caches follow the current account and credential** — key rotation invalidates cached results, older responses do not replace newer cached results, and failed lookups exit the checking state.
- **Archiving and writes to the same record share a cross-process lock** — runtime writes and the final compare/delete in panel and CLI archiving are serialized; a live local maintenance-lock owner is no longer displaced by lock age alone.
- **Transient cold-archive reads can be retried** — concurrent reads of one month are coalesced, and recovered months without key sidecars still participate in newest-record selection.
- **Retrying an interrupted archive publication preserves new records** — the complete key index is republished before hot copies are removed, so an older index cannot hide records already written to the cold file.
- **CLI archive failures return a failure exit code** — runs whose reads or publications all fail report the errors; mixed results retain statistics for successfully archived records.
- **Time labels match the existing calendar** — custom ranges lose the fixed UTC suffix, and Chinese peak-window help matches the Beijing-time editor.
- **Failed session discovery is retried** — temporary workspace or session read failures keep their pending retry, allowing readable usage to be filled in after recovery.
- **Changing the pricing editor language preserves rule times** — unchanged effective instants are retained, and a rate-only edit preserves the other existing rules.
- **Incomplete historical cost updates can be retried** — the panel reports when settings are saved but historical costs are still pending; retrying does not count the cost twice.
- **Requests from a closed panel no longer write back after reopening** — retries, responses, and loading state from the old page do not overwrite the new page.
- **The usage API follows DSH login and access restrictions** — remote requests pass through the host access checks, and unloading the plugin removes its routes.
### Improvements

- **Light and dark themes share the same data colours** — trend charts, donut charts, estimated cost, and cache hit rate use matching colours, while tooltip text continues to follow the theme.
- **Icons match their labels** — usage statistics, models, providers, maintenance, previews, and call counts use icons that reflect their meaning.
- **Price and exchange-rate sync is enabled by default** — with no saved preference, both sync immediately and then every 6 hours. Failures retry on schedule; Sync now updates both prices and exchange rates, and a saved choice to turn automatic sync off is preserved.

## v1.2.4（2026-11-11）
### 新功能
- **界面语言跟随 DSH 自带的八种语言** —— 首次打开跟随宿主语言，手动选择后记住。
- **新增「当月」快捷范围** —— 本月 1 号到今天。
- **日期一律按本机时区** —— 日历不再随界面语言切换，日期旁标出 UTC 偏移。
- **旧记录可以压缩归档** —— `npm run ledger:archive -- --root <数据目录> --apply`；不加参数只打印计划。
- **面板里也能归档** —— 「数据维护」先出计划，二次确认才写入。
### 修复
- **热力图的今天改成绿色描边** —— 不再和蓝色格子混在一起。
- **两个 DSH 进程共用一个数据目录可能丢历史** —— 启动迁移与清理共用一把跨进程锁。
- **宿主用了插件没有的界面语言时，面板会退回浏览器语言** —— 现在跟宿主一起回落到英文。
### Features
- **The panel follows DSH's eight interface languages** — it follows the host language on first open and remembers your choice.
- **A This Month shortcut** — from the first of the month through today.
- **Dates follow this machine's time zone** — the calendar no longer changes with the interface language, and dates name their UTC offset.
- **Old records can be archived** — `npm run ledger:archive -- --root <data folder> --apply`; without it only the plan is printed.
- **Archiving from the panel too** — Maintenance plans first and writes only after a second confirmation.
### Fixes
- **Today's heatmap cell wears a green ring** — it no longer blends into the blue cells.
- **Two DSH processes sharing one data folder could lose history** — startup migration and cleanup now share one cross-process lock.
- **A host language the panel does not ship fell back to the browser language** — it now falls back to English with the host.

## v1.2.3（2026-11-08）
### 修复
- **柱状图最左柱压住纵轴刻度** —— 柱子不再越出绘图区，刻度与悬停位置不变；折线视图不受影响。
- **热力图星期标签与格子错行** —— 标签重新对齐到各自的格子行。
- **热力图悬停提示不显示** —— 提示框改按屏幕定位，不再被面板裁掉。
- **浅色主题下图表与日历看不清** —— 数据色改为跟随主题，浅色对比度达标，深色外观不变。
### 优化
- **面板改为浮动圆角卡片** —— 四角圆角、四周留边，窄窗口不再退化成直角。
- **标题栏独立成圆角卡片** —— 下边框换成柔和阴影，滚动时停在拖拽条下方。
### Fixes
- **The leftmost bar covers the y-axis labels** — bars stay inside the plot; ticks and hover targets are unchanged, and the line view is untouched.
- **Heatmap weekday labels drift off their rows** — each label lines up with its grid row again.
- **The heatmap tooltip never shows up** — it is positioned against the screen again instead of being clipped by the panel.
- **Charts and the calendar are hard to read on a light theme** — data colours follow the theme; light passes contrast and the dark look is unchanged.
### Improvements
- **The panel is a floating rounded card** — rounded on all four corners with a margin, so a narrow window no longer squares it off.
- **The toolbar is a rounded card of its own** — the hard bottom border becomes a soft shadow, and it parks under the drag strip while scrolling.

## v1.2.2（2026-11-07）
### 新功能
- **趋势图可切换柱状图** —— 图表右上角新增「折线 / 柱状」切换；柱状是把每行按 token 类型叠成一根柱子、由总量封顶，柱子自下向上生长（系统开启「减少动态效果」时不播放），选过的视图下次打开仍保留。
- **支持 DSH 0.2.2-alpha.3 / 0.2.2-rc.1** —— 新运行时可直接使用。
### 修复
- **切到「今日」时趋势图只剩屏幕中间几个点** —— 之前会退化成单点兜底、要手动刷新才恢复；现在切过去直接显示当日小时曲线。
### 优化
- **面板不再做无谓的重绘** —— 「今日」格子原本有一个永不停止的呼吸光晕，现在改为固定描边；标题栏与图表提示框不再实时模糊背景。滚动、悬停更顺，长时间挂着也更省电。
- **空闲时不再周期性整页重渲染** —— 后台每 15 秒的轮询在数据没有变化时不再刷新界面。
### Features
- **The trend chart can switch to bars** — a Line / Bars switch sits at the chart's top right; bars stack one column per row by token type with the total on top, grow from the baseline (no growth when the system asks for reduced motion), and the view is remembered next time.
- **DSH 0.2.2-alpha.3 and 0.2.2-rc.1 are supported** — the new runtimes work out of the box.
### Fixes
- **"Today" no longer collapses to a few dots in the middle** — it used to fall back to a single row and needed a manual refresh; the hourly curve now shows as soon as you switch.
### Improvements
- **The panel stops repainting for nothing** — today's calendar cell no longer carries a never-ending glow (it keeps a static outline), and the header and chart tooltips no longer blur their backdrop. Scrolling and hovering are smoother, and leaving it open costs less.
- **An idle panel no longer re-renders on a timer** — the 15-second poll skips the dashboard when the payload has not changed.

## v1.2.1（2026-10-18）
### 新功能
- **支持 DSH 0.2.1-rc.1 / rc.2** —— 新运行时可直接使用。
- **首次打开跟随 DSH 的语言** —— 按 DSH 的 Language 设置选择语言；在面板里选过之后以面板为准。
### 修复
- **用量面板不再被第三方主题压住** —— 侧栏玻璃 / 壁纸类插件不会再盖住面板，透明主题也不会把面板底色「打洞」。
- **切换语言后看板不再变空** —— 中英切换立即刷新，不必再刷新页面；英文的「今日」趋势恢复小时曲线。
- **DeepSeek Account 用量按峰谷价计价** —— 该路由此前全天按谷价计、峰时偏少；升级后历史用量会重新计价（峰时变贵）。
### Features
- **DSH 0.2.1-rc.1 and rc.2 are supported** — the new runtime works out of the box.
- **The panel opens in DSH's language** — it follows DSH's Language setting; a choice made in the panel wins afterwards.
### Fixes
- **Third-party themes can no longer bury the usage panel** — sidebar glass/wallpaper plugins don't cover it, and a theme that blanks the base background can't punch holes in it.
- **Switching the language no longer empties the dashboard** — data refreshes immediately without a page reload, and English keeps its hourly curve for "Today".
- **DeepSeek Account usage is priced with peak/off-peak bands** — that route was charged the off-peak rate all day; existing rows are re-priced on the next scan (peak hours become more expensive).

## v1.2.0（2026-10-15）
### 新功能
- **支持 DSH 0.2.1-alpha.2** —— 声明区间追加精确版本 `0.2.1-alpha.2`；本机 Node 24 严格真实 Cordis smoke 通过（Cordis `4.0.5-alpha.1` / loader `1.0.6-alpha.1` / timer `1.1.7-alpha.1`），CI 已配置 Node 22/24、待执行；仅此精确版本，不代表其他 alpha 版本。
- **模型图标扩到 43 个品牌** —— 从 lobe-icons 固定 revision 取 32 个新商标；9 个 `currentColor` 烘成固定中性色。manifest 继续钉住上游 commit 与逐文件归属，MIT 许可与商标说明随包发布。
- **网关 / 云的包裹 id 还原真实品牌** —— 覆盖 `openai-gpt-5.5`、`databricks-claude-*`、`eu.anthropic.claude-*` 等写法，原始 id 仍优先。
- **状态接口公开内存与账目诊断** —— `/api/all-usage/status` 现在一并给出 `memory`（常驻用量明细行 / 会话记录 / 会话聚合、会话记录缓存占用估算 MiB，`heapUsedMB` / `rssMB` 为整个 Host 进程）、`counters`（诊断操作计数）、`accounting`（当日聚合一致性）与 `mismatch`（首个桶增量不一致样本，无则为 null；样本含内部用量 key 与工作区 ID，不含提示词或回复正文）。
### 优化
- **生效起点也按北京时间** —— 该日期现在表示「那天 00:00（北京时间）」，与时段同一时区。内置 DeepSeek 文本表本来就锚定在北京时间零点（存的是前一天 16:00 UTC），改前界面显示成 UTC 日期（差一天），现在显示正确、原样保存不变；英文界面仍按 UTC，留空仍表示全部历史。
- **成本设置里的时段改用北京时间** —— 峰的时段在宿主里按 UTC 存（DeepSeek 自己的峰时是北京时间 09:00–12:00 / 14:00–18:00），中文界面现在直接按北京时间显示与填写、保存时自动换回 UTC；跨午夜的时段会拆到次日并顺延星期；英文界面仍按 UTC。
- **热力图可以用键盘操作了** —— 每个日期格子对用户就是一个按钮（读屏也按按钮播报），并带读屏可读的名字（如「2026年10月12日 周一：63 次使用」）；整块日历只有**一个 Tab 停靠点**，Tab 落点跟随当前选中 / 获得焦点的日期（初始为今天，今天不在当前跨度内时取最近有使用的一天）；方向键按天 / 按周移动、Home / End 到首尾、回车或空格打开当日明细，悬停提示会跟着焦点走；图例对读屏隐藏（纯装饰），说明文字补上了键盘用法。
- **热力图改成蓝色** —— 方块由 GitHub 绿换成蓝色渐变（同一个强调色按 20/45/70/96% 混进面板底色，明暗主题都保持可读），图例与「今日」光晕同步换色。
- **热力图入场动画不再拖长尾、也不再无视「减少动态效果」** —— 376 格的错峰延迟从「每格 1.2ms、最长 444ms」改为按 25 格循环（最长 **144ms**）：实测挂载 700ms 后仍在跑的动画 **393 → 11**（页面静置后只剩 4 个，其中含「今日」光晕）；「今日」呼吸光晕在 `prefers-reduced-motion: reduce` 下不再启动（它写在行内样式里，媒体查询原本覆盖不到）。
- **趋势图点数封顶 180** —— 半年以内按天，更长先降到 3 天一点再按需扩到周 / 月 / 季 / 年；桶不重叠不丢天，面板标注汇总粒度。实测 1 年 122 点、20 年 120 点。
- **请求日志内部滚动 + 分页** —— 首屏最近 20 条，滚到底再取 20 条（实测 20 → **40 条**）。
- **概览卡片行压缩约四分之一** —— 内边距 16→10px、大数字 26→22px 等，整行 **156 → 114px**。
- **DeepSeek 余额两位小数** —— 主数值 `¥13.8600` → **`¥13.86`**；其它币种仍四位。
- **筛选下拉不再每次渲染都重建** —— 三个菜单的选项列表改由 useMemo 派生、图标在列表构建时解析一次，菜单本身用 React.memo 包裹；真机同口径（开+关各一帧 × 20 轮）**47.96 → 29.4 ms/轮**。
- **用量明细按预算常驻** —— 用量明细不再全部常驻内存：每个会话维护一份摘要（足以把它的 token 与成本从聚合里精确扣回来），**已经定稿的行**在扫描结束后交还账本，查看「请求日志 / 当日明细」时再按需从磁盘读回；启动阶段也改为只列账本目录、按会话读单条记录（原来一次性解析全部记录）。真机 6.6 万行实测这一路径：峰值 156 MB、**静置降到 87 MB**（该数值是那次真机账本的实测样本，会随账本规模与内容变化，不代表与历史无关的总体堆占用），降前降后的日志页逐行一致、总额与逐日聚合一分不差。
- **冷启动再快一倍：小数累加走快路** —— 折叠阶段每加一个成本字段都要做两次 `10n ** k` 幂运算和三次「去尾零」规整，且每条用量的成本在装载与折叠时被**解析两遍**。改为查表取 10 的幂、省掉多余的规整、并把装载时解析出的数直接交给累加缓存后：同一份真机账本（139.3 MB / 1060 条 / 6.6 万行）的**折入 3.83 → 1.80 s**、**加载 2.8 → 2.5 s**，**完整冷启动 ~6.7 → ~4.3 s**（审计基线 8.6 s）。金额逐字校验：离线折叠与线上宿主的总成本完全一致（65,633 次计价）。
- **账本加载阶段提速约 1.5×** —— 每条用量行原先要跑两遍校验 + 两次成本快照解析（每次 11 个小数域），且「已是最新格式」的记录在装载时还会被再全量解析一遍；两处都消除后，同一份 156.7 MB 真实账本、**只计加载阶段**（读盘 + 归一化 + 展开）从 **4.2 s（审计基线）降到 2.2–3.2 s**（纯加载进程 2.2 s；聚合状态同时存活时因堆压力约 3.2 s）。这组旧基线的**完整冷启动**（含把 6.6 万条折进聚合 cube）为首次 9.8 s / 稳态 7.5 s，其中折入耗时 4.3 s 未变；后续首建扫描优化见下文。
- **首次建账复用会话观察快照** —— 在提供 `observeSession` 的 runtime 上跳过未使用的投影构建，并在扫描退出时释放观察租约；较旧 runtime 仍兼容 `readSession`。固定 570 会话的隔离对照中，ready 中位数 935.753 → 95.329 秒（−89.8%），两侧均完整读取全部会话日志，18 层原始账目一致。该计时包含独立测试宿主开销，不代表在线 DSH 启动耗时。
- **冷分页先从会话摘要构建索引** —— 冷查询先用摘要定位、筛选和排序，再按页读取所需明细；摘要不能精确描述范围时仍走完整读取回退。固定 67,328 行账本的隔离对照中，首屏中位数 2.946 → 0.287 秒（−90.2%），遍历 3,367 页为 7.187 → 4.770 秒（−33.6%），行及逐层账目一致。代价是 settled heap 增约 6.05 MiB，warm 后页 p99 中位数增加约 4.14 ms。
- **定价回填与时段核对合并为一次扫描** —— 价格同步和定价设置更新共用一次用量行遍历，避免对同一账本分别做两轮核对。固定账本隔离回放中，ready 中位数 21.883 → 18.131 秒（−17.1%），原地全量聚合重建 23.445 → 19.793 秒（−15.6%）；六层原始账目一致。
- **定价快照不再每次重算路由清单** —— 价格表要遍历全部用量行（本机 6.5 万条）才能列出用过的模型；该结果改为按「数据 / 定价 revision」缓存，只在两者变化时重算（模型化实测：每次 3.4 ms → 命中约 0 ms）。
- **按范围的旧查询结果不再滞留** —— 结果键里带 revision，旧条目永远读不到却仍占内存；现在数据或定价一变就清掉（每条约 30–115 KB × 最多 20 条）。
- **首屏快照只带一份时区日历** —— 面板每次开屏会请求自己那份（本地或 UTC），不再同时传两份（原来两份各占一半）；按范围的「会话数」仍来自 /query，口径不变。
- **每天的会话 id 明细只保留近期** —— 超过 180 天的日子仍带数量与聚合，但不再拖着历史上所有会话 id（面板看旧日期的日志本就按需拉取）。
- **旧存储文件不再长期占盘** —— 账本改用「一条记录一个文件」后，原来的整单位文件（本机 32 个分片 + 一个遗留大文件，合计约 178 MB）已被逐条播种成新结构；账本现在会在**确认新结构已有记录**后删除这些旧文件并留下一次性的标记，失败则下次启动重试。
- **账本体积按路由去重** —— 同一条路由（供应商 / 模型）以前在每条用量里都重复一份身份对象；改为每条记录共享一张身份表、用量只存索引。实测本机 1059 条记录 **91.3 → 74.7 MB（−18.2%）**。
- **账本改写方案已就位（性能数字来自隔离的真实账本副本基准，未测在线写入时延）** —— 会话记录改一条一文件存储，替代「每次更新重写整个分片」：实测单次更新 **273 ms → 中位 4.6 ms**（最大的会话 74 ms），整个分片目录 **13.27 → 11.88 MB**；冷启动在同一份真实数据上从 **8–9 s 降到 3.0 s**（首次含迁移 5.5 s）。
- **客户端 bundle 缩小约 7.6%** —— 品牌图标改为由宿主按需提供（`GET /api/all-usage/icon?key=`，新增品牌不再增加体积），并清掉一批无人调用的客户端函数和再也渲染不出的样式规则；`lib/client.js` 从 v1.1.18 的 257,854 B 降到 **238,143 B（约 7.6%）**。
- **渲染不再被无关状态带着重画** —— 趋势 / 热力图（376 格）入参改为稳定引用，图标几何提到模块级；真机实测整页 DOM **6266 → 1719 节点**。
- **品牌图标规则更省心** —— 图标清单改由 manifest / 目录推导，以后加品牌不用手改清单；没有品牌图标的模型显示插件自己的**层叠标记**（不是空圆点），不指向任何品牌。
### 修复
- **修复「谷时段被记成峰时」** —— DSH 可能整场会话只发一次 `request/context`，而插件把这条**会话级**时间戳当成每次请求的计费时刻：实测 20:02 的调用按 14:10 的峰时窗口计价，峰谷**费率**与「峰/谷」标记一起错（本机 6.6 万条里有 1.6 万条受此影响）。现在会话级时间戳只在 30 分钟内有效（超时改用调用自身的时间），对账过程也会把历史里「比调用早 30 分钟以上、且该会话没有与这条记录 turn/step 对应的时间戳」的行按调用时间重新计价一次。逐请求（turn/step）时间戳的语义不变。
- **同一模型的多个路由合并为一个筛选项** —— 按模型名归并（忽略大小写与 `供应商/` 前缀），宿主同样按模型名匹配。
- **模型筛选不再显示供应商命名空间** —— 只显示模型名，取值仍是原始 id（实测 25 项里含 `/` 的为 0）。
- **供应商 / 模型下拉不再无限下延** —— 限高 `min(60vh, 420px)` 内滚，打开时滚到当前选中项。
### Features
- **DSH 0.2.1-alpha.2 is supported** — the declared range gains the exact version `0.2.1-alpha.2`; the strict real Cordis smoke passes locally on Node 24 (Cordis `4.0.5-alpha.1` / loader `1.0.6-alpha.1` / timer `1.1.7-alpha.1`), and CI is configured for Node 22/24 pending execution; this exact version only — no other alpha versions implied.
- **43 model brands** — 32 new marks from the pinned lobe-icons revision; nine had currentColor baked to a fixed neutral. The manifest still pins the upstream commit and its per-file attribution, and the MIT licence and trademark notice ship with the package.
- **Gateway and cloud ids resolve to the real brand** — covers openai-gpt-5.5, databricks-claude-*, eu.anthropic.claude-*; the raw id still wins.
- **The status endpoint exposes memory and accounting diagnostics** — `/api/all-usage/status` now also reports `memory` (resident usage detail rows, session records and session aggregates, the estimated session-record cache size in MiB, and `heapUsedMB` / `rssMB` for the whole Host process), `counters` (diagnostic operation counts), `accounting` (today's aggregate consistency) and `mismatch` (the first bucket-delta inconsistency sample, or null; the sample carries the internal usage key and workspace ID, never prompts or reply bodies).
### Improvements
- **The effective-from date follows Beijing time too** — the date now means 00:00 Beijing, the same zone as the windows. DeepSeek's built-in text plan already anchors at Beijing midnight (stored as 16:00 UTC the day before) and used to display as the previous calendar day; it reads correctly now and saves back unchanged. English keeps UTC, and an empty field still means the whole history.
- **Time-of-day pricing is edited in Beijing time** — the host stores peak plans in UTC while DeepSeek's own peak hours are 09:00-12:00 and 14:00-18:00 Beijing time, so Chinese now shows and accepts those times directly and converts back on save (a window crossing midnight moves to the next weekday); English keeps UTC.
- **The heatmap is keyboard-operable** — every date cell is a button to the user (screen readers announce it as one) and carries a screen-reader name (for example "2026-10-12 Monday: 63 uses"); the calendar has a **single tab stop**, so Tab lands on the selected/focused day (today initially, or the most recent day with usage when today is outside the span); arrows move by a day or a week, Home/End jump to the ends, Enter or Space opens the day's detail, and the tooltip follows focus; the legend is hidden from screen readers because it is decorative, and the note mentions the keyboard.
- **The heatmap is blue now** — cells switch from GitHub green to a blue ramp (one accent mixed into the panel surface at 20/45/70/96%, so it stays readable in both themes), and the legend and today's glow follow.
- **The heatmap entrance no longer trails and no longer ignores reduced motion** — the 376-cell stagger went from 1.2 ms per cell (a 444 ms tail) to a 25-cell wrap (144 ms); measured animations still running 700 ms after mount drop from **393 to 11** (four once the page settles, the today pulse among them), and that pulse is skipped under prefers-reduced-motion because an inline style had put it out of the media query's reach.
- **The trend chart is capped at 180 points** — a span up to half a year stays daily, a longer one drops to three days first and widens on demand; buckets never overlap or drop a day, and the panel names the stride.
- **The request log scrolls in its own box and pages as you go** — newest 20 rows first, 20 more at the end (20 to 40 measured).
- **The summary row is about a quarter shorter** — padding 16 to 10px, big numbers 26 to 22px: 156 down to 114px.
- **The DeepSeek balance reads with two decimals** — ¥13.8600 becomes ¥13.86, while any other currency keeps the four the API reports.
- **The filter menus stop rebuilding on every render** — their option lists are derived with useMemo (icons resolve once, when the list is built) and the menu itself is wrapped in React.memo; measured in the panel over 20 open/close cycles: **47.96 ms down to 29.4 ms** per cycle.
- **Usage detail rows follow a residency budget** — usage detail rows are no longer all resident: each session keeps a digest (enough to unwind its tokens and cost from the aggregate exactly), rows whose pricing is final are handed back to the ledger once a scan finishes, and the request log reads them from disk again on demand; a cold start now lists the ledger directory and reads one record per session instead of parsing every record at once. Measured on a real 66k-row ledger for this path: peak 156 MB, **steady state 87 MB** (a measured sample for that ledger that moves with ledger size and content, not a total-heap figure independent of history), with the log pages byte-identical and the totals unchanged.
- **Cold start halves again: the decimal path takes a fast route** — every accumulated cost field paid for two `10n ** k` powers and three trailing-zero normalizations, and each usage row's cost was parsed twice (once on load, once when folded). A power table, fewer normalizing passes and handing the load-time parse to the accumulator cache took the same real ledger (139.3 MB, 1060 records, 66k rows) from a **3.83 s fold to 1.80 s** and a **2.8 s load to 2.5 s**: a **full cold start of about 4.3 s instead of 6.7 s** (the audit measured 8.6 s). The money is unchanged to the last digit — an offline fold and the live host agree exactly (65,633 priced calls).
- **The ledger's load phase got about 1.5x faster** — every usage row ran two validation passes plus two cost-snapshot parses (eleven decimal fields each), and a record already in the current format was parsed in full again when it was applied; both are gone. On the same 156.7 MB of real data, the **load phase alone** (read, normalize, expand) went from the audit's **4.2 s to 2.2-3.2 s** (2.2 s in a lean process, about 3.2 s while the aggregation state is live). That earlier **full cold start** (including folding 66k rows into the cubes) measured **9.8 s on the first start and 7.5 s in steady state**, with folding unchanged at 4.3 s; the later first-scan optimization is described below.
- **First-install scans reuse observed session snapshots** — on runtimes providing `observeSession`, the scan skips unused projection construction and releases the observation lease on exit; older runtimes continue to use `readSession`. In an isolated, fixed 570-session comparison, median ready time fell from 935.753 to 95.329 seconds (−89.8%); both variants still read every session log and matched across all 18 raw accounting layers. The measurement includes the isolated harness and is not an online DSH startup time.
- **Cold request-log pages index from session digests** — cold queries use digest metadata to locate, filter and order rows, then load page payloads on demand; an incomplete digest still falls back to the full read. In an isolated 67,328-row ledger comparison, median first-page time fell from 2.946 to 0.287 seconds (−90.2%) and all 3,367 pages from 7.187 to 4.770 seconds (−33.6%), with rows and layered totals matching. The trade-off was about 6.05 MiB more settled heap and a 4.14 ms increase in median warm-page p99.
- **Pricing backfill and temporal reconciliation share one scan** — pricing sync and settings updates visit the usage rows once instead of running separate passes. In an isolated replay of a fixed ledger, median ready time fell from 21.883 to 18.131 seconds (−17.1%) and an in-place full aggregation rebuild from 23.445 to 19.793 seconds (−15.6%); all six raw accounting layers matched.
- **The pricing snapshot stops rebuilding its route list every time** — listing the models in use walks every usage row (65k here); the result is cached per data/pricing revision now and only rebuilt when either changes (modelled: 3.4 ms per call to about 0 ms when cached).
- **Superseded scope results no longer linger** — the cache key carries the revision, so an old entry could never be read again while still holding 30-115 KB apiece (up to 20); a data or pricing change clears them now.
- **The first-paint snapshot carries one timezone calendar** — the panel asks for its own copy (local or UTC) instead of both, which used to split the payload in half; per-range session counts still come from /query, so the numbers are unchanged.
- **Per-day session ids ride along only for recent history** — a day older than 180 days keeps its counts and aggregates but no longer drags every session id ever recorded (opening an old day's log already fetches it on demand).
- **The old storage files no longer stay on disk** — after the ledger moved to one document per record, each legacy whole-unit file (32 shards plus a leftover monolith, about 178 MB here) has been seeded into the new tree; the ledger now removes those files once the tree provably holds records, leaves a one-time marker, and retries on the next start if anything fails.
- **Ledger rows share one identity table per session** — a route (provider / model) used to repeat its identity object on every usage item; rows now carry an index into one shared list. Measured: 1059 records drop from **91.3 to 74.7 MB (−18.2%)**.
- **The ledger write-amplification fix is ready (benchmarked on an isolated real-ledger copy; online write latency was not measured)** — one file per session record replaces rewriting a whole shard on every update: measured **273 ms to a 4.6 ms median** (74 ms for the largest session), the shard directory drops from **13.27 to 11.88 MB**, and a cold start on the same real data falls from **8-9 s to 3.0 s** (5.5 s for the first one, which migrates).
- **The client bundle is about 7.6% smaller** — brand marks are now served by the host on demand (GET /api/all-usage/icon?key=, so a new brand no longer grows the bundle), and a batch of client helpers nobody calls plus orphaned style rules no markup can render is gone; `lib/client.js` drops from the 257,854 B of v1.1.18 to **238,143 B (about 7.6%)**.
- **Unrelated state no longer redraws the charts** — the trend chart and the 376-cell heatmap take stable props now and icon geometry lives at module level; measured: the page DOM drops from **6266 to 1719 nodes**.
- **Brand icon rules need less care** — the icon list is derived from the manifest and the directory, so a new brand needs no hand-edited list; a model without a bundled brand shows the plugin's own stacked-layers mark (never an empty dot), which implies no brand.
### Fixes
- **Fixed calls labelled peak that actually ran off-peak** — DSH can emit `request/context` once per session, and the plugin billed every later call at that session-level instant: a 20:02 call was priced in the 14:10 peak window, so both the peak rate and the badge were wrong (16k of this machine's 66k rows were affected). A session-level stamp now only counts within 30 minutes (past that the call's own time is used), and the reconciliation pass re-prices stored rows whose stamp is more than 30 minutes older than the call and which have no turn/step stamp of their own. Per-request stamps keep their meaning.
- **Routes of one model share a single filter entry** — grouped by model name (case ignored, vendor namespace dropped), matched the same way on the host.
- **The model filter no longer shows the vendor namespace** — the model name only, while the value stays the raw id (0 of 25 entries still contain a slash).
- **The provider and model menus no longer run past the window** — capped at min(60vh, 420px) with their own scroll, and they open on the current selection (scrolled into view).

## v1.1.18 (2026-10-07)
### 新功能
- **「近 7 天」范围** —— 含今天的 7 个日历日，作用于摘要 / 趋势 / 模型表 / 日志 / 筛选 / CSV。
- **热力图跨度可切换** —— 30 天 / 90 天 / 12 个月 = 5 / 13 / 53 列，格子随之变大（实测 34px vs 18px）；默认仍 12 个月，与时间范围互不影响。
- **标题旁版本指示** —— 显示运行版本；一致时小字「已是最新」，落后时高亮「最新 vX.Y.Z」，点击开 GitHub 仓库。

### Features
- **A seven-day range** — seven calendar days including today; scopes the summary, trend, model tables, request log, filters and CSV.
- **A switchable heatmap span** — 30 days / 90 days / 12 months draw 5 / 13 / 53 columns, so shorter spans get larger cells (34px vs 18px measured); twelve months stays the default and the span is independent of the time range.
- **A version indicator in the header** — the running version, plus “Up to date” in small text or a highlighted “Latest vX.Y.Z”; clicking it opens the GitHub repository.

## v1.1.17 (2026-10-01)
### 修复
- **桌面端又能保存了** —— 写接口原要求 `Origin` 与 loopback 同源，而 Electron 转发时会删掉它；改为以进程令牌授权，`Origin` 存在时仍校验，`Host` 仍限 loopback。
- **缺 `usageBacked` 不再误判** —— 旧宿主不发该字段，面板不再渲染成「账本无用量」，改为「用量未知」三态。
- **令牌轮换自愈** —— 状态轮询带派生 `capabilityId`；写入遇 403 自动重取令牌并重试一次，文案改为「进程令牌已失效」。
### 新功能
- `/api/all-usage/status` 增加 `pluginVersion` 与 `capabilityId`，宿主与页面版本不一致时面板会提示重启。

### Fixes
- **The desktop client can save again** — writes required an `Origin` matching the loopback host, which Electron strips when forwarding; they are now authorized by the process capability, a present `Origin` is still validated and `Host` stays loopback-only.
- **A missing `usageBacked` is no longer a verdict** — an older host omits the field and the panel rendered it as “no ledger usage”; it now degrades to a distinct “usage unknown” state.
- **A rotated capability heals itself** — the status poll carries a derived `capabilityId`; a write rejected with 403 re-reads the capability and retries once, and the message names a stale capability.
### Features
- `/api/all-usage/status` reports `pluginVersion` and `capabilityId`, so a host/page version mismatch can say “restart DSH” instead of staying invisible.

## v1.1.16 (2026-09-29)
### 新功能
- **支持 DSH 0.2.0-rc.2** —— 真机 Cordis smoke 全过；区间加 `>=0.2.0-rc.2 <0.2.1-0`，已验证增至 6 个运行时，CI 12 个作业。

### Features
- **DSH 0.2.0-rc.2 is supported** — the real Cordis smoke passes; the declared range gains `>=0.2.0-rc.2 <0.2.1-0`, the verified list grows to six runtimes and CI to twelve jobs.

## v1.1.15 (2026-09-28)
### 新功能
- **中国法定节假日全天谷价** —— 峰谷计划可带显式节假日日期（支持区间写法与一键抓取当年安排）；内置 DeepSeek 表自带 2026 年 33 天官方安排，官方直连与已映射行零配置生效，快照记录 `pricingHoliday`。
### 优化
- **成本设置合并成一张可编辑价格表** —— 映射列 + 四个价格框 + 上下文档位 / UTC 峰谷编辑器；仅存在于配置的行仍可见、可改、可删。
- **峰谷计划可按模型编辑** —— 接口返回去重的 `temporalSchedules` 与每行来源标记；改计划按文档口径对账历史，改价格永不改写历史。

### Features
- **Chinese statutory holidays price as a full off-peak day** — a peak plan can carry explicit holiday dates (ranges and a one-click fetch of the year's arrangement); the built-in DeepSeek plan ships the 2026 33-day arrangement, so first-party and mapped rows need no configuration, and snapshots record `pricingHoliday`.
### Improvements
- **Cost Settings is one editable price table** — a mapping column, four price boxes and context-band / UTC peak editors; rows that exist only in the configuration stay visible, editable and removable.
- **Peak plans are editable per model** — the payload carries deduplicated `temporalSchedules` plus per-row provenance; changing a plan reconciles that model's history, while price edits never rewrite history.

## v1.1.14 (2026-09-27)
### 修复
- **`deepseek-flash` 补进内置峰谷表** —— 峰值时段成本此前被少算约 57%；已带豁免结论落盘的记录一次性迁移。报告者 @baileyh8（#2）。

### Fixes
- **`deepseek-flash` joins the built-in peak table** — peak-hour cost had been under-reported by roughly 57%; records stored with the exempt verdict are migrated once. Reported by @baileyh8 (#2).

## v1.1.13 (2026-09-25)
### 新功能
- **支持 DSH 0.1.7-rc.2** —— 真机 smoke 全过，进入声明区间与 CI 矩阵（桌面客户端即该运行时线）。
### 优化
- smoke 对 0.1.7 的抽象 settings seam 版本感知；`0.1.5-rc.2` 纳入 CI；`check-package` 会拦下「声明已验证却不在 CI 矩阵 / 档位表」的情况。

### Features
- **DSH 0.1.7-rc.2 is supported** — the real smoke passes, and the line joins the declared range and the CI matrix (the desktop client runs on it).
### Improvements
- The smoke is aware of 0.1.7's abstract settings seam; `0.1.5-rc.2` joins CI; and `check-package` now fails when a runtime is called verified without appearing in the CI matrix and the profile table.

## v1.1.12 (2026-09-25)
### 修复
- **runtime smoke 不再手数路由** —— 此前断言 dispose 恰好移除 9 条，v1.1.11 加路由后所有 smoke 作业失败并连带发布失败；期望值改由路由清单推导。
### 说明
- v1.1.11 只发了 GitHub Release，**未进 npm**（发布工作流校验 tag，已发布的 tag 不移动），其修复随本版到达 npm。

### Fixes
- **The runtime smoke no longer counts routes by hand** — it asserted that dispose removed exactly nine, so v1.1.11's new route failed every smoke job and its own publication; the expectation is now derived from the route list.
### Notes
- v1.1.11 reached GitHub Releases but **never npm** (the publish workflow verifies the tag and a published tag is never moved); its fix reaches npm users with this release.

## v1.1.11 (2026-09-25)
### 修复
- **桌面端关闭按钮不再被盖** —— 面板改为从 `--dsh-windows-titlebar-height`（40px）之下开始。
- **预留标题条其实从未生效** —— 未设置的 localStorage 键被读成 `0` 并通过了 `>= 0` 判断，宿主标记 / Overlay / UA 兜底全是死代码。
### 优化
- 预留高度来源顺序改为宿主声明 → Overlay 矩形 → UA，localStorage 仍可覆盖。
- 新增 `GET /api/all-usage/client-env`（并以 `clientEnv` 出现在 status），正是它从桌面应用之外暴露了上面的 bug。

### Fixes
- **The desktop client's close button is no longer covered** — the sheet now starts below `--dsh-windows-titlebar-height` (40px on Windows).
- **The reserved strip never actually applied** — an unset localStorage key read as `0`, passed the `>= 0` check and returned early, leaving the host marker, the overlay geometry and the user-agent fallback as dead code.
### Improvements
- The reserved height now comes from the host declaration, then the overlay rectangle, then the user agent, with localStorage still overriding everything.
- A new `GET /api/all-usage/client-env` route (surfaced as `clientEnv`) is what exposed that bug from outside the desktop app.

## v1.1.10 (2026-09-14)
### 修复
- **账本快路径回归** —— 0.1.5 把 `listSnapshots()` 改名 `list()`，修订号拿不到导致每次基线重读全部日志（479 会话 / 431 次读取 / 约 13 分钟）；两种拼写都接受后恢复跳过。
- **基线期间的工作区变更不再丢** —— 扫描结束后立刻重放。
### 优化
- 工作区注册表每 30 秒额外轮询一次；status 暴露探针计数（累计，不被基线重置）。
### 说明
- 升级后首次启动仍会读一遍全部日志（旧账本没有 `lastRevision`），从下一次启动起才免读。

### Fixes
- **The ledger fast path is back** — DSH 0.1.5 renamed `listSnapshots()` to `list()`, so no revision was available and every baseline re-read every log (479 sessions, 431 reads, about 13 minutes); both spellings are accepted again and unchanged sessions are skipped.
- **A registry change during a baseline is no longer dropped** — it is remembered and replayed as soon as the scan settles.
### Improvements
- The workspace registry is polled every 30 seconds as well, and status exposes the probe counters (cumulative, never reset by a baseline).
### Notes
- The first start after upgrading still reads every log once (older records carry no `lastRevision`); re-read avoidance starts from the next start.

## v1.1.9 (2026-09-12)
### 修复
- **删除工作区不再抹掉历史** —— 探针丢弃其账本行、恢复又跳过 `sourceCwd` 失效的行，两者叠加销毁了已记录的历史。
### 优化
- 被移除工作区的用量汇总成一行「已删除」；`retargetSession()` 就地改键，未落账的实时用量也保留。
- 账本行保留原 workspace id 与 cwd（改键只在内存副本）；严格注册边界不变，旧 `unregistered:` 行不复活。

### Fixes
- **Deleting a workspace no longer erases its history** — the probe dropped its ledger rows while recovery skipped rows whose `sourceCwd` no longer mapped, and together they destroyed recorded history.
### Improvements
- Usage from removed workspaces is summed into a single **Deleted** row, and `retargetSession()` re-keys live aggregates in place so usage that had not reached the ledger survives too.
- Ledger rows keep their original workspace id and cwd (re-keying happens on the in-memory copy only), the strict registration boundary is unchanged and legacy `unregistered:` rows are never resurrected.

## v1.1.8 (2026-09-11)
### 修复
- README 仍引用 0.1.5 之前的兼容声明与停在 0.1.1 的验证矩阵，与 v1.1.6 / v1.1.7 之后的 `package.json` 矛盾；中英已改齐。
### 优化
- CI smoke 覆盖 `0.1.5-rc.1`，并按运行时版本选择 cordis / loader / timer 线。

### Fixes
- The README still quoted the pre-0.1.5 compatibility declaration and a matrix that stopped at 0.1.1, contradicting `package.json` after v1.1.6/v1.1.7; both languages now agree.
### Improvements
- CI smoke covers `0.1.5-rc.1` and selects the cordis/loader/timer line per runtime version.

## v1.1.7 (2026-09-11)
### 修复
- 兼容区间改为按元组带预发布分支 —— node-semver 只放行「同 `major.minor.patch` 且自带预发布标签」的比较符，旧的宽区间把目标运行时 `0.1.5-rc.1` 静默判为不支持。

### Fixes
- The compatibility range now carries an explicit prerelease branch per tuple: node-semver only admits a prerelease when a comparator shares its `major.minor.patch` and carries a prerelease tag, so the previous broad range silently rejected the target runtime `0.1.5-rc.1`.

## v1.1.6 (2026-09-11)
### 修复
- **DSH 0.1.5 兼容** —— 该版本用 `snapshotEvents()` 取代 `events`，实时 flush 会写空账本记录（`lastSeq: -1`）；现在优先 `events`、否则退回 `snapshotEvents()`。
- smoke 断言账本保留被 flush 会话的序号与用量，并覆盖 0.1.5-rc.1。
### 优化
- 兼容区间放宽到 `>=0.1.1-rc.1 <0.1.6`，`0.1.5-rc.1` 进入已验证列表。

### Fixes
- **DSH 0.1.5 compatibility** — it replaces `events` with `snapshotEvents()`, so live flushes wrote empty ledger records (`lastSeq: -1`); event access now prefers `events` and falls back to `snapshotEvents()`.
- The smoke asserts the persisted ledger keeps a flushed session's sequence and usage, and covers 0.1.5-rc.1.
### Improvements
- The declared range widens to `>=0.1.1-rc.1 <0.1.6` and `0.1.5-rc.1` joins the verified list.

## v1.1.5 (2026-09-07)
### 新功能
- **工作区注册表自动探针** —— 监听 `domain/changed`，增量同步（只扫新增、逆折叠移除、未变化零重扫）；手动刷新控件 / 路由 / 按钮一并移除。
### 修复
- 用量严格限定于已注册工作区；`sourceCwd` 失效的账本行恢复时跳过，并按源路径校验归属。

### Features
- **An automatic workspace-registry probe** — it follows `domain/changed` and syncs incrementally (only new workspaces are scanned, removals are subtracted by inverse folding, unchanged ones are reused); the manual refresh control, route and button are gone.
### Fixes
- Usage is strictly limited to registered workspaces; ledger rows whose `sourceCwd` no longer maps are skipped during recovery, and the source path is persisted so ownership can be validated.

## v1.1.4 (2026-09-03)
### 新功能
- **DeepSeek 峰谷计费成为一等、带版本的「分时价格计划」** —— cost schema v2，快照记录计费时刻、时间来源、UTC 档位与策略 id / 哈希。
- **内置一线档位表** —— v4-flash / v4-flash-vision-exp / v4-pro，按 UTC 工作日 01:00-04:00 与 06:00-10:00；峰值费率是数据，不是自动折扣。
- **半开边界且只看 UTC** —— 周末全天谷时，观众时区与夏令时都影响不了结果。
- **确定性复用** —— 同一 turn/step 的后续样本仅在 identity / 桶 / 档位 / 策略全等时复用，跨峰值边界不继承价格。
- **受控对账** —— 一线快照按用量时刻重定价，v1 快照迁移到 v2，窗口不覆盖则 fail closed 为 `unsupported`。
- **路由安全边界** —— 只对一线 deepseek 或显式映射到官方条目的路由生效；中转路由保持静态价并标 `route-not-official`。
- **尊重官方生效时刻** —— 从 2026-08-16T16:00:00Z 起算（vision-exp 为 08-21），更早的用量 fail closed。
- **真实厂商品牌图标** —— 请求日志 / 调用详情 / 模型表 / 成本设置表改用 11 个品牌 SVG（构建期内嵌 data URI，运行时不联网）。
- **图标来源随包发布** —— manifest 钉住上游 commit 与逐文件归属，缺许可或归属即构建失败。
### 优化
- 请求上下文归档持久化并参与增量播种；真 LRU + 512 条上限；整折时清理陈旧上下文。
- 已定价的 v2 快照跨目录刷新仍可审计：policy hash 不含实时费率，只有显式 `repriceTemporal` 才重估。
- 策略归档支持有序窗口并拒绝跨规则重叠；非法时段配置保持可见并 fail closed。
- 实时重同步原子化（权威快照重建并持久化账本，失败保留 dirty 状态）；权威性改为基于证明，滞后快照只 upsert。
- 构建期 SVG 守卫（`scripts/svg-guard.mjs`）拒绝外部 `url()` / `image-set()` / `@import`、DOCTYPE / CDATA / 处理指令与外部资源元素。
### 修复
- 审计后加固：CDO/CDC 相邻 `@import`、命名空间 `<svg:style>` 内的 `@import`、CSS 转义 `url(`、外部 `image-set()` 全部拒绝；style 属性在原始与实体解码两份文档上检查。
- CSS 检查只在 style 属性与 `<style>` 体内运行（注释与文本不误报）；对抗样本断言的是拒绝原因。
- 模型筛选下拉也显示品牌图标，三张看板截图刷新。

### Features
- **DeepSeek peak/off-peak billing became a first-class, versioned temporal plan** — cost schema v2 records the billing instant, its time source, the UTC band and the policy id/hash in every snapshot.
- **A built-in first-party rate table** — v4-flash / v4-flash-vision-exp / v4-pro for the UTC weekday windows 01:00-04:00 and 06:00-10:00; peak rates are data, never an automatic discount.
- **Half-open boundaries, UTC only** — weekends are off-peak all day and neither the viewer's timezone nor DST can change a result.
- **Deterministic reuse** — a later sample for the same turn/step reuses a snapshot only when identity, buckets, band and policy all match, so a message crossing a peak boundary never inherits the price.
- **Controlled reconciliation** — first-party snapshots are re-priced against their usage instant, v1 snapshots migrate to v2, and an uncovered instant fails closed as `unsupported`.
- **Route safety boundary** — the plan applies only to first-party deepseek routes or routes explicitly mapped to the official entry; reseller routes keep the static price and are labelled `route-not-official`.
- **The official effective instant is respected** — the plan starts at 2026-08-16T16:00:00Z (08-21 for vision-exp) and earlier usage fails closed.
- **Real vendor brand icons** — the request log, call details, model table and cost-settings table use eleven brand SVGs (embedded as data URIs at build time; the runtime never touches the network).
- **Icon provenance ships with the package** — the manifest pins the upstream commit and per-file attribution, and the build fails without the licence or attribution.
### Improvements
- The request-context archive is persisted and seeds incremental folds; a real LRU with a 512-entry cap; full folds clear stale contexts.
- Priced v2 snapshots stay auditable across catalog refreshes: the policy hash excludes live rates and only an explicit `repriceTemporal` re-estimates them.
- Policy archives support ordered, non-overlapping windows and reject cross-rule overlap; an invalid temporal config stays visible and fails closed.
- Live resyncs are atomic (an authoritative snapshot rebuilds and persists the ledger record, failures stay dirty) and authority is proof-based: lagging snapshots only upsert.
- A build-time SVG guard (`scripts/svg-guard.mjs`) rejects external `url()` / `image-set()` / `@import`, DOCTYPE / CDATA / processing instructions and every external-resource element.
### Fixes
- Hardened after an independent audit: CDO/CDC-adjacent `@import`, `@import` inside a namespaced `<svg:style>`, CSS-escaped `url(` and external `image-set()` targets are all rejected, and style attributes are checked on both the raw and entity-decoded document.
- CSS checks run only on style attributes and `<style>` bodies (comments and text cannot false-positive), and the adversarial fixtures assert the rejection reason.
- The model filter dropdown shows brand icons too, and the three dashboard screenshots were refreshed.

## v1.1.3 (2026-09-01)
### 新功能
- 成本统计支持上下文档位，可展开官方费率表。
- 确定性用量不变量 + 脱敏 fixture 回放命令。
- Node 22/24 CI 矩阵（含包内容检查与 0.1.1-rc.1 / rc.2 真机 smoke）。
- 三份社区 issue 模板（数据不一致 / 启动失败 / 成本计算）。
### 优化
- flush 不再重建干净会话的账本（脏记录合并，退出时 drain）。
- 派生账本分 32 个稳定哈希分片，只重写受影响的分片。
- scope query 与 53 周热力图改用 ingest 期 cube + BigInt 精确累加。
- 热力图指针跟踪与渲染路径隔离（memo + rAF 合并，后台标签节流兜底）。
- 客户端产物 276 KB → 177 KB（固定版本 Terser）。
### 修复
- **账本序号契约贯穿所有读写路径** —— 只接受 `-1` 哨兵或非负安全整数；污染键与非规范数字一律标记重建并持久化原因。
- **折叠存疑时全量重建** —— 序号不连续、折叠起点之前有非法序号、尾部未前进，都不再尾部折叠。
- **定价与刷新时序** —— 读写前等待持久化配置；定价 revision 变化优先；只在影响成本时提升 revision；目录哈希排除 `fetchedAt`。
- **在飞的官方模型搜索彻底失效化** —— 删行、关面板、目录替换都会提升行代际。
- **服务端 auto-sync 标志是唯一真相** —— 客户端不再用本地状态播种草稿。
- **时区与时间桶** —— 半小时偏移不丢事件；趋势标签用真实桶边界；DST 回拨的重复小时分别成桶。
- **工作区身份** —— 以不同 id 重建时强制全量重建；顶层与历史条目不一致的行标为不可用。
- **HTTP 与激活边界** —— peer 必须是 loopback（含 IPv4-mapped）；激活前必须有 `webServer`。
- **发布与构建守卫** —— 拒绝缺失或未跟踪的生成 bundle；手动 npm 恢复必须校验 tag 与完整 SHA。
### 文档
- 记录兼容矩阵、本地可复算与供应商账单的区别、缓存 / Token 示例与 fixture 工作流。

### Features
- Cost statistics became tier-aware with expandable official rate schedules.
- Deterministic usage invariants plus a redacted fixture replay command.
- A Node 22/24 CI matrix with package-content checks and required real DSH smoke coverage for 0.1.1-rc.1 and rc.2.
- Three community issue templates (data inconsistency, startup failure, cost calculation).
### Improvements
- A clean session's ledger is no longer rebuilt at flush: dirty records are coalesced and drained on disposal.
- The ledger is stored in 32 stable-hash shards, so an update rewrites only its own shard.
- Scoped queries and the heatmap build from ingest-time cubes with exact BigInt accumulators.
- Heatmap pointer tracking is isolated from the render path (memoized parts, rAF-coalesced coordinates, a throttled fallback for background tabs).
- The shipped client artifact dropped from about 276 KB to about 177 KB with pinned Terser.
### Fixes
- **The ledger sequence contract covers every read and write path** — only the `-1` sentinel or a non-negative safe integer is accepted; polluted keys and non-canonical numbers are flagged for rebuild with the reason persisted.
- **Any doubt about folding triggers a full rebuild** — broken sequence continuity, an invalid sequence before the fold start, or a tail that did not advance no longer tail-folds.
- **Pricing and refresh ordering** — reads and writes wait for the persisted configuration, a pricing revision change wins over concurrent data, revisions only bump for cost-affecting changes, and the catalog hash excludes `fetchedAt`.
- **In-flight official-model searches are invalidated for good** — deleting a row, closing the panel and replacing the catalog all bump the row generation.
- **The server-persisted auto-sync flag is the single truth** — the client no longer seeds the draft from local state.
- **Timezones and buckets** — fractional-hour offsets no longer drop events, trend labels use real bucket boundaries, and both repeated hours of a DST fall-back day stay distinct.
- **Workspace identity** — a workspace recreated with a different id forces a full rebuild, and rows whose top-level workspace disagrees with their items are marked unusable.
- **HTTP and activation boundaries** — the socket peer must be loopback (IPv4-mapped included) and `webServer` must exist before the Host activates.
- **Release and build guards** — a missing or untracked generated bundle is rejected, and manual npm recovery must verify the tag and full commit SHA.
### Documentation
- Documented the compatibility matrix, the difference between local replayable statistics and provider billing, cache/token examples and the fixture workflow.

## v1.1.2 (2026-08-30)
### 新功能
- models.dev 价格目录同步（持久缓存、可选 6 小时自动同步、模型映射与手工覆盖）。
- cc-switch 兼容的四桶成本快照（倍率只作用于总额）。
- 账本 v3 成本快照、未计价计数、导出成本列与成本设置面板。
- 可搜索的当前模型选择器与自动官方模型查找。
- 环形图的 Token / 成本明细；按日期索引的查询与 revision 作用域缓存。
### 修复
- 不再把推理 Token 收两次费；已定价历史在目录更新后保持稳定。
- 已保存映射不再显示空模型字段；会话引导或读取失败不丢首批实时事件；拒绝超大请求体与非法时间戳。

### Features
- models.dev catalog sync with a persisted last-good cache, optional 6-hour auto sync, mappings and manual overrides.
- cc-switch-compatible four-bucket cost snapshots, with multipliers applied to the total only.
- Ledger v3 cost snapshots, unpriced counters, cost columns in exports and the cost-settings panel.
- Searchable current-model selectors and automatic official-model lookup.
- Token/cost details in the donut legends, date-indexed queries and revision-scoped caches.
### Fixes
- Reasoning tokens are no longer charged twice, and priced history stays stable across catalog updates.
- Saved mappings no longer reopen with an empty model field, first live events survive bootstrap or read failures, and oversized bodies and invalid timestamps are rejected.

## v1.1.1 (2026-08-29)
### 修复
- 为兼容注册表，以新的修订号重发 v1.1 包。

### Fixes
- The v1.1 package was reissued under a new patch version for registry compatibility.

## v1.1.0 (2026-08-29)
### 新功能
- 结构化 Provider / requested / actual / display 身份字段（保留旧 `model`）。
- 向后兼容的账本 v2 适配器。
- 共享 scope 查询与隐私安全分页接口（`/query`、`/records`），单日 scope 增加小时行。
- 三个筛选维度互相独立可组合，选项只列当前范围内实际用过的值。
- 统一筛选贯穿聚合、热力图、趋势与导出。
- 可选 Token 趋势图（平滑曲线、可切序列、单日用小时桶）。
- Token 占比环形图（排名图例与悬停明细）。
- 常驻请求日志标签页（分页表、选中明细、CSV 导出）。
### 优化
- records 分页改 revision 排序 + 预计算；聚合加 memo 并只渲染活动标签页。
### 修复
- 修复显示标签含 ` / ` 的身份碰撞；检测被截断或替换的日志；三类计数分开定义；趋势与 tooltip 的一系列渲染修复。

### Features
- Structured Provider / requested / actual / display identity fields, keeping the legacy `model`.
- A backward-compatible ledger v2 adapter.
- Shared scoped query and privacy-safe paged APIs (`/query`, `/records`), with hourly rows for single-day scopes.
- Workspace, provider and model filters are independent and combinable, and options list only values used in the selected range.
- Unified filtering spans aggregates, the heatmap, trends and exports.
- A selectable Token trend chart (smooth curves, switchable series, hourly buckets for single days).
- Token-share donut charts with ranked legends and hover details.
- A persistent Request Logs tab (paged table, selected-row detail, CSV export).
### Improvements
- Records pagination uses revision ordering and precomputed values; aggregates are memoized and only the active tab renders.
### Fixes
- Fixed identity collisions from display labels containing ` / `, detected truncated or replaced logs, kept the three counters separately defined, and fixed a series of trend/tooltip rendering issues.

## v1.0.9 (2026-08-26)
### 新功能
- 轻量 `/api/all-usage/status` 契约（实例 ID、单调 revision、扫描进度、同步健康）。
- 同步健康可见性（跳过 / 读取 / 账本恢复 / 失败 / 快照可用性）。
- revision 驱动的客户端刷新（只在实例或 revision 变化时取全量）。
### 修复
- 失败时保留上一次视图，提供重试与有界退避。

### Features
- A lightweight `/api/all-usage/status` contract (instance id, monotonic revision, scan progress, sync health).
- Sync-health visibility (skipped, read, ledger-recovered, failed, snapshot availability).
- Revision-driven client refresh: the full snapshot is fetched only when the instance or revision changes.
### Fixes
- The last successful view survives failures, with a retry action and bounded backoff.

## v1.0.8 (2026-08-24)
### 新功能
- **重启免读游标** —— 用持久化日志修订号作为变更信号，未变更会话直接从账本应用。
### 修复
- 重启不再重读每个会话的历史。

### Features
- **A restart read-avoidance cursor** — the persisted log revision is the change signal, so unchanged sessions are applied straight from the ledger.
### Fixes
- Restarts no longer re-read every session's history.

## v1.0.7 (2026-08-23)
### 新功能
- 增量账本游标（未变会话从账本播种，变化会话只折叠新尾部）。
- 全零用量守卫；`tokenSemantics` 语义声明。
### 修复
- 降低长历史的启动扫描成本；防止实时重试重复计数。

### Features
- An incremental ledger cursor: unchanged sessions seed from the ledger and changed ones fold only the new tail.
- An all-zero usage guard and a machine-readable `tokenSemantics` declaration.
### Fixes
- Startup scan cost on long histories is reduced, and live retries no longer double-count.

## v1.0.6 (2026-08-23)
### 新功能
- 持久化逐会话用量账本（在 `session/flush` 边界写入）；日志删除后用量仍在；缺失时自动重建。
### 修复
- 防陈旧基线覆盖新账本；重复键规范化与退出期写入守卫；非法存储单元名；Cordis 定时器上下文不再致命。

### Features
- A durable per-session usage ledger written at the `session/flush` boundary; flushed usage survives log deletion and is rebuilt automatically when logs are missing.
### Fixes
- Stale baselines no longer overwrite newer ledger records; duplicate keys are normalized and writes are guarded during disposal; invalid storage unit names are fixed; inactive Cordis timer contexts are no longer fatal.

## v1.0.5 (2026-08-21)
### 新功能
- 自定义起止日期范围；热力图仍固定最近 53 周；有界范围给出独立会话计数。
### 修复
- 基线重试带退避；退出或刷新竞争后停止在飞扫描与陈旧轮询。

### Features
- Custom start/end ranges, a heatmap that stays a fixed latest-53-week view, and distinct session counts for bounded ranges.
### Fixes
- Baseline retries back off, and in-flight scans and stale polling stop after disposal or refresh races.

## v1.0.4 (2026-08-18)
### 修复
- 加固 loopback / 同源 / 方法 / 令牌检查；允许省略 `Origin` 的同源余额 GET；英文模式统一 UTC。

### Fixes
- Hardened loopback, same-origin, method and token checks; allowed same-origin balance GETs without `Origin`; and standardised English mode on UTC.
