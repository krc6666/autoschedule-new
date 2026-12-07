# autoschedule 值机系统｜项目地图

资料日期：2026-11-12。依据：当前仓库 `spec.md`、`README.md`、依赖声明和关键源码；源码基线 `f90f276`。本文用于向其他 AI 介绍项目、定位代码及讨论后续改进，不替代产品规格或中央规则合同。

本次仅核对文档和源码，没有重新运行应用、完整测试或线上验收；不以旧交付记录证明当前线上状态。本文不含真实人员名单、配置文件、班表或数据库。

## 1. 可以直接发给其他 AI 的介绍

我正在维护一个机场值机保障自动排班系统，项目名 autoschedule，已经有可操作的浏览器应用。它根据当天航班、保障时段、各岗位需求、人员资质、休假、值班备勤以及过去归档记录，生成可人工修改的岗位班表。

主要入口有总览、配置、航班、排班、规则、统计、历史。系统有 A/B 两个组，人员、岗位资质、规则和班表历史各自独立；航班模板和每周计划共用。同一个人一天可能承担多个航班，必须检查资质、夜班、重叠、衔接和工时，再考虑岗位轮换、公平、疲劳、跨工作日恢复和轻松班次机会。

系统支持生成、重新排班、归档并排后天、人工换人和交换、历史编辑、问题原因分析，以及 Excel、离线 HTML 和图片导出。缺少合法人员时可以保留局部空岗并说明原因，不能靠不合法的自动安排补满。人工调整有明确的受控越权边界，需要保留警告。

技术上使用 TypeScript、Lit、Zustand 与 Immer，HiGHS/WASM 在浏览器中求解，通常通过 Web Worker 运行。业务数据保存在当前浏览器 localStorage，没有业务后台、账号或自动跨设备同步；通过配置 Excel 迁移当前组资料和历史。在线航班查询会访问外部服务，但不等于把人员和班表上传保存。

我希望持续改进排班效果、规则维护、解释能力、操作效率和稳定性。请先区分已有功能、需要改进的行为和新增能力；把硬规则与偏好分开，不把公平目标当作绝对资格限制，不直接推倒重写。这个项目与独立的登机口排班系统不同，不能套用其 Python、OR-Tools、SQLite 或接机/登机/大件业务规则。

## 2. 使用与业务地图

### 页面入口

| 页面 | 当前职责                                                                   | 讨论改进时看什么                             |
| ---- | -------------------------------------------------------------------------- | -------------------------------------------- |
| 总览 | 当前日期、航班、人员和排班状态                                             | 是否便于识别当天是否准备完整                 |
| 配置 | 人员与休假类别、岗位性质和资质、航班模板、每周计划、配置导入导出           | 长期配置是否容易维护，组内与共用设置是否清楚 |
| 航班 | 当天航班、时段、在线计划对账与增补                                         | 临时变化、换季、本季航班与备用模板的区别     |
| 排班 | 生成、重新排班、停止、人工换人和交换、上一班对照、原因说明、归档与结果导出 | 缺岗原因、改班效率、是否保存实际人员和警告   |
| 规则 | 中文规则卡片、开关、参数、结构化规则及搜索                                 | 哪些必须满足，哪些只是尽量优化，配置是否重复 |
| 统计 | 月度轮值、普通重点与末班重点次数、疲劳、当日航班数和轻松班次               | 月份、实际与修正、归档与当前结果是否混算     |
| 历史 | 按日期查看归档、导入、删除/清空、完整历史编辑                              | 原始事实保留、编辑失败回退、历史能否追溯     |

### 一次排班的操作路径

1. 选择 A/B 组，维护人员、岗位资质、工作状态及本季航班。
2. 选择工作日期，核对当天航班与保障时段、当天人员及半休。
3. 生成或重新排班；系统只计算当前目标日期，不提前生成未来几班。
4. 检查空岗、提醒及排班反馈，必要时输入人员、拖动、交换或人工补位。
5. 归档当天结果，或“归档并排后天”；后续统计与轮岗按各自合同消费归档事实。
6. 按需导出当天结果；换设备时导出配置并在目标设备预览导入。

### 容易混淆的边界

| 概念                           | 含义与边界                                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 当天航班 / 航班模板 / 本季航班 | 当天航班是真实当日输入，模板是可复用资料，本季范围由组内岗位及显式启停编译；备用模板不自动表示本季使用   |
| 普通重点 / 末班重点            | 普通重点按用户维护的“航司＋规范岗位”集合；末班重点按已勾选航班及适用类别，两套账本不能互相替代           |
| 实际 / 基础 / 人工修正         | 最终人员拥有实际工作和疲劳；首次人工修改前基准用于次数拆解，最终次数按各自统计合同合并修正，不能重复累计 |
| 当前结果 / 归档历史            | 当前结果与同日历史在统计中按规定替代防双计；不同目标使用不同历史窗口，不能一概让草稿参与跨日规则         |
| 岗位备注 / 人工备注 / 系统说明 | 业务岗位原文影响职责识别；人工说明和自动决策不是同一个字段，不能用界面省略文字覆盖业务原文               |
| 局部空岗 / 计算失败            | 允许有原因的安全空岗；没有可用安全结果时保留原班表，不能把未完成方案当作合法成品                         |
| 自动 / 人工调整                | 自动必须守住资格等硬限制；人工对部分限制可受控突破并报警，不表示自动也能突破                             |

### 规则讨论的重点

- **安全与资格：** 人员规范状态、岗位资质、夜班能力、时间重叠、跨航班衔接、工时与锁定等。普通岗位最小衔接默认 90 分钟；有效分流、督导复用和人工越权分别有独立边界，不能泛化为随意兼任。
- **岗位与覆盖：** 常规、引导、机动督导、分流、行政支援等分类行为不同。行政支援人员不参加自动排班；常规人员承担支援岗位仍按实际工作计负荷。指定督导补位、KE166 与 TR121/H02 有专项合同，不推广到所有航班。
- **半休与跨日：** 按日期保存半休选择；运营日上午为 06:00–12:00。恢复、资质预留、值班目标及补位例外要按现有优先级理解，不能用“均衡”统称。
- **公平与轮换：** 岗位频率、连续轮岗、同班航班数、末班分类差值、疲劳和轻松班次各自有比较口径。尤其同班航班数均衡有受控硬目标及回退合同，不能误写成普通软偏好。
- **月度轻松班次：** 提前下班、下午无航班均衡分别可开关，默认开启、目标差距 1，属于尽量满足；受限可超过目标，不为凑次数破坏覆盖。参考目标同月、更早的完整归档，不把未归档草稿当历史。
- **统计与排班分开：** 月度疲劳展示累计当月实际保存的岗位点数，不自动变成求解的新目标；查看月份、修正次数和更改资质也不能重写过去实际工作。

具体阈值、例外和优先级请回到 [spec.md](./spec.md) 与 [中央规则合同](./src/domain/rules/schedule-rule-contract.ts)，本图只提供定位摘要。

### 运行、保存与迁移

业务计算在浏览器本地完成，localStorage 的当前状态版本为 12，存储键为 `autoschedule.state.v1`；存储键末尾的 v1 不代表数据仍为版本 1。同站点的本地数据不会自动同步到另一台电脑或浏览器，清理站点数据前应导出资料。

配置 Excel 包含**当前组**人员、岗位与资质、规则、轮值、半休、次数修正及历史，并带 A/B 共用模板和每周计划；它不是整套 A/B 双组备份。迁移两组需分别核对和导出/导入。整份配置可走“换设备完整恢复配置”，局部更新、缺表、明确空表及共用模板替换有各自保留/覆盖策略，不以“全部覆盖”概括。

排班结果 Excel、离线 HTML 和 PNG 用于班表查看与分发，不能替代完整配置迁移。专用末班次数文件也不替代历史和配置。在线航班查询是显式外部读取入口，见 `src/infrastructure/flight-query.ts`；人员与排班业务没有远端写入后台。

整体模型的预算与整次运行期限不同：当前月无有效末班人工次数账本时整体模型预算为 150 秒，有有效修正或清零基准时为 300 秒；整次运行外层最多 10 分钟。正常完成立即返回。手动“停止并采用”或到期采用均要求已有通过完整后置和最终检查的安全结果；否则保留原班表。无 Worker 的同步回退可能延迟期限响应。

## 3. 技术总览

```text
浏览器
  |
  v
src/main.ts
  |
  v
src/app.ts
  |
  +--> ApplicationCoordinator ------ UI 命令、视图、日期、运行生命周期
  +--> Autoschedule Store ------------ 唯一应用状态源
  |       |
  |       +--> application actions ---- 配置、规则、排班、历史、统计、工作簿
  |       +--> infrastructure ---------- localStorage、Excel、分享、浏览器偏好
  |       +--> UI model ---------------- Lit 页面与组件
  |
  +--> 排班运行
          |
          +--> schedule-runner
          |       +--> Web Worker（浏览器支持时）
          |       +--> 主线程回退（无 Worker 时）
          |
          +--> domain/kernel/scheduling-kernel
                  +--> prepareSchedule：航班、岗位、资质、运行事实
                  +--> optimizeDailySchedule：日模型与词典序目标
                  |       +--> SolverPort
                  |               +--> HiGHS WebAssembly 顺序目标
                  |               +--> 项目内 HiGHS 原生多目标适配
                  +--> schedule-safety-session：统一派生 partial/final 安全快照、守卫、警告和凭证
                  |       +--> schedule-guard：规则守卫集合
                  |       +--> schedule-safety-credential：凭证指纹与安装校验
                  +--> schedule-ledger：只消费安全 session 的结果账本
                  +--> coverage：岗位补全、机动督导、行政/引导处理
                  +--> post-schedule reviews：恢复、截止、轮岗、公平、CX 分散
                  +--> ScheduleResult：岗位、空缺、工时、疲劳、反馈、决策证据
```

## 4. 依赖方向

```text
UI（只读投影 + UICommand）
  -> app（Store、actions、controllers）
      -> domain（排班事实与规则）
      -> infrastructure（存储、Excel、Worker、求解器适配）

domain -/-> DOM、localStorage、Excel、Worker
UI     -/-> Store 直接写入、求解器直接调用
```

`src/domain/solver/solver-port.ts` 是求解器接缝：领域模型只描述变量、约束、目标和结果；具体 HiGHS/WASM 或项目内原生实现留在 `src/infrastructure/solver/`。`src/app/` 负责把领域和基础设施接到应用生命周期，`src/app.ts` 只做根组件装配。

## 5. 目录分层

### 根目录

- `AGENTS.md`：协作纪律、职责边界、验证和推送门槛。
- `spec.md`：当前产品事实、排班规则合同、数据与导入导出边界。
- `HANDOFF.md`：窗口交接快照，不替代产品事实。
- `README.md`：面向使用者的入口说明。
- `package.json`：Vite、TypeScript、Vitest、HiGHS 运行脚本。
- `package-lock.json`：依赖锁定，包含本地 `vendor/highs-ts` 包引用。
- `index.html`、`src/main.ts`：浏览器应用入口。
- `vite.config.ts`、`tsconfig*.json`：构建、Worker、应用和 Node 配置。
- `dev.py`、`start-autoschedule.bat`：本地开发/预览启动辅助入口。
- `.github/workflows/validate.yml`、`.github/workflows/deploy-pages.yml`：验证与 Pages 分发。当前部署工作流消费 `Validate` 成功事件，仅自动部署 `main` 的成功 push，也支持手动触发；上传前检查版本指纹。本图不证明当前线上版本。
- `public/`：配置模板等不经 TypeScript 打包的静态资源。
- `vendor/highs-ts/`：项目内 HiGHS 原生多目标实现及浏览器构建产物。
- `src/model.ts`：`AppState`、人员、航班、岗位、历史、排班结果等跨层数据类型。
- `src/defaults.ts`：默认人员、航班、岗位和规则设置。
- `src/styles.css`、`src/utils.ts`：全局样式和通用前端工具。
- `src/schedule.worker.ts`：浏览器 Worker 的领域排班入口；消息协议在 `src/infrastructure/`。
- `PROJECT_MAP.md`：本地图。

### `src/app/`：应用编排与状态变更

只负责把 UI 命令提交到唯一 Store，并协调生命周期；不承载排班业务规则。

- `application-coordinator.ts`：视图切换、命令分发、应用启动。
- `store/autoschedule-store.ts`：唯一应用状态 Store。
- `configuration-actions.ts`：人员、航班、岗位、模板等基础配置。
- `leave-type-actions.ts`、`flight-season-actions.ts`：组内休假类别、本季航班与换季核对命令。
- `policy-actions.ts`、`policy-collection-actions.ts`：规则开关和结构化规则命令；结构化规则实体类型从 registry 派生。
- `schedule-actions.ts`、`schedule-run-controller.ts`：生成、停止、安装排班结果和运行偏好。
- `application-view-state.ts`：当前页面、日期、运行状态和视图侧状态。
- `history-actions.ts`、`statistics-actions.ts`：归档与统计操作。
- `workbook-actions.ts`、`workbook-import-controller.ts`：工作簿导入导出流程。
- `controllers/`：配置、规则、记录、排班、传输等类型化 UI 命令编排。

### `src/domain/`：排班领域核心

不读取 DOM，不写浏览器存储。这里是岗位、人员、时间、疲劳、轮岗和反馈的事实实现。

- `kernel/`：当天排班主流程、模型、结果物化、账本、安全 session、覆盖和后置管线。
- `assignments/`：岗位分配工厂、时间处理、值班、`KE166`、证据和调整。
- `candidates/`：候选资质、硬约束、候选选择和候选排序。
- `coverage/`：岗位完整性、早班分流、机动督导和团队长兼任覆盖。
- `duty-roster/`：值班与备勤计算。
- `flights/`：航班计划、岗位规则、任务生成、下一工作班和周计划。
- `records/`：按日期保存的半休选择等记录事实。
- `feedback/`：把最终业务事实及有效决策整理为可读反馈。
- `reviews/`：排班完成后的安全复核、公平、恢复、截止、轮岗和反馈证据。
- `rules/`：中央规则合同、规则注册表、执行计划、设置、跨航班规则和半休约束。
- `rules/structured-policy-contract.ts` + `rules/structured-policy-settings.ts`：结构化规则类型、唯一登记、默认值和 normalize；UI/命令与 Excel 只消费其 adapter 标识。
- `solver/`：求解器端口、局部重排 intent 编译、整体重排模型、重排安全图和用户可读错误；业务调用方只传具名 intent，底层让步策略由 `solver/reassignment-intent.ts` 统一展开。
- `statistics/`：疲劳、末班重点岗位次数、同岗频率、月度统计和工作负荷。
- `shared/`：排班事实、时间、跨工作日负荷和统一领域共享模型。

同航司重点岗位及相关安全、半休规则定位：

- `rules/airline-rotation.ts`：统一解析航空公司、规范岗位和 `航空公司 + 规范岗位` 轮换键；业务备注优先于物理柜台名。
- `kernel/daily-combination-model.ts`：构造同日同航司控制/一号“优先避免”的软目标，另构造独立的一号限次等硬约束；不能把两者都解释为互斥硬规则。
- `candidates/assignment-eligibility.ts`：自动补位、后置安全重排和人工调整共用的资格诊断。
- `kernel/daily-schedule-safety.ts`：最终班表的防御性硬约束复核；同日同航司控制/一号软偏好本身不能使整表被拒绝。
- `rules/schedule-rule-contract.ts`、`rules/built-in-rule-registry.ts`：中央硬约束合同和执行入口。
- `rules/half-rest.ts`：半休人员筛选、上午候选限制、后续空缺补位和半休优化变量/约束。
- `records/half-rest-selections.ts`：按日期保存与读取半休人员和方式；`shared/schedule-run-preferences.ts` 清洗并传递本次运行输入。保存的日期选择与本次运行参数不能混为一份临时内存。
- `statistics/monthly-staff-fatigue.ts`、`statistics/relaxed-shift-statistics.ts`：月度疲劳与轻松班次的领域统计；`reviews/relaxed-shift-balance.ts` 消费对应事实优化机会，不在页面另算。
- `kernel/daily-schedule-result.ts`：从求解变量物化完整方案、空缺原因、决策证据和安全结果。
- `kernel/schedule-preparation.ts`：把状态、日期和按次偏好整理成一次排班的唯一运行事实。

### `src/infrastructure/`：外部边界

- `storage.ts`、`state-restoration.ts`：版本化 `localStorage` 保存、恢复和迁移。
- `excel.ts`、`excel-worksheet.ts`：通用 Excel 工作表读写。
- `excel-rule-settings.ts`：规则设置的 Excel 合同；结构化规则工作表名从 registry 查询，列布局仍由各 adapter 保持。
- `late-priority-counts-excel.ts`：末班重点岗位次数导入导出。
- `legacy-schedule-excel.ts`：旧版手工排班历史导入与覆盖隔离。
- `duty-roster-excel.ts`：值班表导入导出。
- `share.ts`：离线 HTML 与 PNG 班表分享；配置迁移走工作簿导入导出链。
- `schedule-runner.ts`：排班运行边界、进度、安全中间结果和停止控制。
- `src/schedule.worker.ts`、`schedule-worker-protocol.ts`：Worker 入口和消息协议；Worker 入口实际位于 `src/` 根目录。
- `solver/highs-solver.ts`：`SolverPort` 的 HiGHS 适配、WASM/Native 初始化、顺序/原生词典序求解、目标锁定和结果转换。
- `browser-preferences.ts`、`flight-query.ts`：浏览器偏好和航班查询边界。
- `workbook-configuration-contract.ts`、`leave-types-excel.ts`、`half-rest-selections-excel.ts`、`flight-season-excel.ts`：配置工作簿合同及休假、半休、本季与换季资料的转换。

### `src/ui/`：展示层

基于 Lit。组件只渲染应用模型并发出 UI 命令，不直接改 Store 或调用领域规则。

- `components/autoschedule-app.ts`：根组件、导航、导入导出入口和页面挂载。
- `components/overview-page.ts`：工作台概览。
- `components/config-page.ts`、`components/staff-config-section.ts`、`components/position-rules-section.ts`：人员、岗位和航班配置。
- `components/flights-page.ts`、`components/weekly-flight-plan-section.ts`：航班和周计划。
- `components/schedule-page.ts`、`components/schedule-grid.ts`、`components/schedule-toolbar.ts`：排班结果、调整和工具栏。
- `components/half-rest-selector.ts`：当前日期半休人员选择，并把按次偏好提交给排班运行。
- `components/statistics-page.ts`、`components/staff-load-table.ts`：负荷与末班重点岗位统计。
- `components/history-page.ts`、`components/archived-schedule-board.ts`：历史归档。
- `components/policy-page.ts`、`components/policy-settings-form.ts`、`components/policy-rule-ledger.ts`：规则设置和规则说明。
- `components/*dialog.ts`：导入、值班、航班选择、交换分析等对话框。
- `projections/`：把领域状态投影成页面模型和规则展示文本。
- `events/ui-command.ts`：UI 到 app 层的类型化命令。

### `tests/`

- `tests/app/`：Store、动作、控制器和应用生命周期。
- `tests/domain/`：排班规则、求解模型、资质、轮岗、反馈、统计和安全复核。
- `tests/infrastructure/`：Excel、存储、Worker/Runner、HiGHS 和分享边界。
- `tests/ui/`：Lit 组件、页面交互和视图投影。
- `tests/architecture/`：模块职责、依赖方向、边界和构建配置。
- `tests/integration/`：完整排班结果的语义质量和快照。
- `tests/performance/`：求解器、页面、周计划和大规模夹具压力测试。

测试中最接近完整真实入口的辅助夹具是 `tests/helpers/generate-schedule.ts`；求解器适配边界集中在 `tests/infrastructure/highs-solver*.test.ts`，日模型和半休合同集中在 `tests/domain/daily-schedule-optimizer.test.ts`。

## 6. 排班执行链

```text
AppState
  |
  v
createScheduleGenerationFacts
  |
  v
normalizeScheduleRunPreferences
  |- 读取当前日期保存的半休人员与方式，规范化本次输入
  |
  v
prepareSchedule
  |- 航班按开始时间排序
  |- 生成自动任务
  |- 计算资质池和运行事实
  |- 根据半休偏好收窄上午候选
  |- 锁定值班目标与跨工作日保护目标
  |
  v
optimizeDailySchedule
  |- 构造 staff/vacancy 变量
  |- 应用硬约束、覆盖、值班、资质预留和跨航班保护
  |- 构造半休变量、硬约束和目标
  |- 通过 SolverPort 运行顺序/原生词典序目标
  |- 生成可检查的 DailySchedulePlan
  |
  v
schedule-ledger + passive positions
  |
  v
coverage mutations
  |- 岗位补全、岗位下沉、团队长/机动督导覆盖
  |
  v
post-schedule mutations
  |- 末班重点岗位公平与频率
  |- 跨工作日恢复与次班截止
  |- 同日早晚 CX 重点岗位分散
  |- 连续岗位轮岗与 KE166 收尾复核
  |- 月度轻松班次机会调整及采用后的再复核
  |
  v
最终安全检查、空岗原因与安全凭证
  |- 不安全的后置阶段撤回，必要时局部清空并重新检查
  |- 仅通过最终检查的完整结果可成为运行中的可采用快照
  |
  v
最终结果
  |- assignments / vacancies
  |- 工时、疲劳和统计
  |- warnings
  |- systemNotes / decisionTrace
  |- 反馈和可解释的阻塞原因
```

## 7. 状态与数据边界

```text
用户编辑
  -> UI command
  -> controller
  -> app action
  -> Store / AppState
  -> localStorage autoschedule.state.v1

按日期保存的半休选择
  -> 当前日期选人/准备草稿
  -> 确认后写入该组 halfRestSelections
  -> 本次运行偏好
  -> schedule controller
  -> normalizeScheduleRunPreferences
  -> Worker 消息或主线程回退
  -> prepareSchedule / daily model

Excel 导入
  -> workbook controller/action
  -> infrastructure parser
  -> 结构化配置或历史覆盖
  -> Store

排班结果
  -> ScheduleResult
  -> history/archive 或当前 assignments
  -> statistics / feedback / UI projections
```

关键事实源：

- 当前配置事实：`AppState.staff`、`flights`、`positionRules`、`settings`；组内数据由当前组投影取得，不能绕过组切换直接制造第二份配置。
- 日期选择与运行输入：`halfRestSelections` 保存各日期半休，`ScheduleRunPreferences` 携带规范化的本次选人/方式。跨工作日恢复模式仍是长期规则设置。
- 当前排班事实：`AppState.assignments`，不是页面文字或旧决策记录。
- 已归档事实：`AppState.history`；各规则按自己的完整性与日期窗口消费。部分当月统计合并当前结果并替代同日历史，跨工作日与月度轻松均衡参考窗口不能直接照搬页面统计。
- 规则优先级：`src/domain/rules/schedule-rule-contract.ts`，不是 UI 展示文本。
- 外部格式：`src/infrastructure/` 中的 Excel、存储和分享转换器。

## 8. 常用开发命令与验证边界

```powershell
npm.cmd run dev              # 启动 Vite 开发服务器
npm.cmd run typecheck        # TypeScript 项目检查
npm.cmd test                 # 普通测试，不含性能目录
npm.cmd run test:performance # 性能与压力测试
npm.cmd run build            # 生产构建
npm.cmd run verify           # 类型检查、普通测试、性能测试、构建
```

实现、测试、产品事实、数据模板或构建/运行配置变更按 `AGENTS.md` 要求，在 commit/push 前完成 `npm.cmd run verify`。行为与发布任务另按 `docs/acceptance/README.md` 维护验收记录，自动检查不替代现场业务证据。纯协作地图整理只需核对引用及：

```powershell
git diff --check
```

## 9. 按问题找代码

```text
规则事实/优先级      -> spec.md + schedule-rule-contract.ts
结构化配置合同       -> rules/structured-policy-contract.ts + rules/structured-policy-settings.ts
规则注册/执行顺序    -> built-in-rule-registry.ts + scheduling-execution-plan.ts
候选资质/硬约束      -> candidates/assignment-eligibility.ts
主求解模型           -> kernel/daily-schedule-model.ts + kernel/daily-combination-model.ts
半休规则             -> rules/half-rest.ts + shared/schedule-run-preferences.ts
按日半休记录         -> records/half-rest-selections.ts
求解器接口/实现       -> solver/solver-port.ts + infrastructure/solver/highs-solver.ts
运行生命周期          -> app/schedule-run-controller.ts + infrastructure/schedule-runner.ts + schedule.worker.ts
最终安全与结果        -> kernel/daily-schedule-result.ts + kernel/daily-schedule-safety.ts + kernel/schedule-safety-session.ts + kernel/schedule-finalizer.ts
覆盖与补缺           -> coverage/ + kernel/schedule-finalizer.ts
安全重排/后置复核    -> reviews/ + solver/reassignment-intent.ts + solver/reassignment-optimizer.ts
统计与公平           -> statistics/ + reviews/
月度疲劳展示         -> statistics/monthly-staff-fatigue.ts
轻松班次均衡         -> statistics/relaxed-shift-statistics.ts + reviews/relaxed-shift-balance.ts
页面设置             -> ui/components/ + app/controllers/ + app/*-actions.ts + structured-policy-settings.ts
导入导出             -> infrastructure/ + app/workbook-actions.ts
构建/发布             -> vite.config.ts + .github/workflows/deploy-pages.yml
```

不要把新的业务规则直接堆进 `src/app.ts`、UI 组件或 `scheduling-kernel.ts` 入口；先找到拥有该业务事实的职责模块，再由中央管线接入。

## 10. 使用这份地图讨论改进

先给出一个具体例子：哪个工作日、哪组、哪些航班与岗位、哪些人员有资格、现在怎样安排、希望怎样改变。再区分问题属于候选、安全硬规则、覆盖回退、目标顺序、后置改写、数据迁移还是界面表达，避免只在界面改显示掩盖领域问题。

涉及多处使用的开关、规则或数据字段，先沿 `rule-propagation-matrix.md` 核对输入、候选、整体求解、补缺/轮岗、人工修改、最终安全、反馈、存储和 Excel；只改第一处分配不等于规则已生效。讨论新功能时优先深化现有模块，避免复制一套规则或为了维护方便改变现有业务。

本图是导航快照。规则以 `spec.md` 和 owner 后续明确裁决为准，执行路径以当前源码为证据。已发现旧文档将 Pages 描述为直接随 main 推送部署，而当前工作流实际经 `Validate` 成功事件触发；这里只记录实际入口，不修改发布策略或宣称发布已完成。后续调整相关机制时需单独核对规范与验收材料。

本次仅更新此地图，未改程序、业务资料、配置或发布流程，未执行应用测试、commit、push 或部署。
