# 打包审计台

登记打包审计剖面，记录构建前后各模块的引入链与最终体积分布。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

生产预览运行 `npm run preview`。首页可前往路线图册、产物取证与预算复核或分包方案实测。

- 路线图册可分别打开三段剖面并核对浏览器加载记录。
- 产物取证与预算复核可读取当前构建资源和页面请求记录。
- 分包方案实测可运行依赖路径、产物差异、双语交接、分段报告和制品摘要五种场景。运行记录包含实际浏览器传输字节和业务结果，可选择一笔记录按预算签发并下载回执。

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 扫描记录 | `scan` | 扫描记录 | 扫描范围、入口文件、依赖深度 |
| 依赖图谱 | `graph` | 依赖图谱 | 根模块、直接依赖、传递依赖 |
| 补丁模块 | `polyfill` | 补丁模块 | 补丁名称、目标API、体积开销 |
| 转译记录 | `transpite` | 转译记录 | 源语法、目标语法、转换次数 |
| 压缩记录 | `minify` | 压缩记录 | 源文件、压缩算法、压缩比例 |
| 资源目录 | `assetdir` | 资源目录 | 目录路径、文件数量、总体积 |
| 类型文件 | `type_only` | 类型文件 | 声明路径、依赖声明、是否剥离 |
| 桶文件 | `barrel` | 桶文件 | 桶路径、重导出数、是否保留 |
| 外部依赖 | `external` | 外部依赖 | 包名、引入方式、打包结果 |
| 副作用模块 | `sidefx` | 副作用模块 | 模块路径、副作用类型、是否保留 |
| 二进制资源 | `binary` | 二进制资源 | 资源路径、原始体积、编码方式 |
| 环境变量 | `environment` | 环境变量 | 变量名、替换值、注入位置 |
| 产物体积 | `assetdir2` | 产物体积 | 产物路径、目标体积、是否通过 |
| 体积预算 | `size2` | 体积预算 | 预算项、设定上限、当前实际 |
| 审计报告 | `report3` | 审计报告 | 报告标题、审计范围、生成时刻 |
| 趋势分析 | `trend` | 趋势分析 | 分析对象、起始版本、终止版本 |
| 优化建议 | `advise` | 优化建议 | 建议对象、优化方向、预估收益 |
| 体积告警 | `alarm` | 体积告警 | 告警项、告警阈值、当前数值 |

## 路线图册：两次测量并排复核与缺图补测

`frontend/desk.html`（原生 ES 模块，由 Vite 多页入口构建）在原有“访问测量 / 访问复核”之外，新增了完整的缺图补测工作流，全部状态持久化在浏览器 localStorage：

- `bundle-audit-desk:route-visits`：访问测量记录（沿用原键与字段，新增 `createdAt / actor / condition / chartEvents / rerunId` 等可选字段）。
- `bundle-audit-desk:atlas-ledger-v1`：并排对照（comparisons）、补测领取（claims，编号 `BC-YYYYMMDD-0001`）、补交结果（submissions：概要回执或真实图结果，带观察条件与传输事实）、可比确认/撤销（confirmations）、采用与替换采用（adoption/adoptionHistory）、接手人复跑领取（reruns，编号 `RR-0001`）、关联新比较（`linkedFromComparisonId`）与处理轨迹（trace）。
- `bundle-audit-desk:operator` / 会话内 `bundle-audit-desk:desk-tab-id`：当前值班人与标签标识；多标签页共享台账并通过 `storage` 事件互相刷新，每个标签的当前对照选择只保存在页面内存中，补交结果始终按补测编号绑定原比较，不会串到其它标签改选的山脊对。

界面入口（`desk.html` 的“两次测量并排复核”）支持：

1. 选两份访问建立并排对照，逐侧区分 **当时没有看图**、**有看图但没重新传输**（同文档再次挂载同一高程图 URL 命中缓存，零新增下载）与 **本次补测有结果**。
2. 从缺图侧领取补测（同一比较允许多位值班人各领一次、同一人也可再次领取），保存“只到概要”的回执，或在卡片内实际打开高程详图后回传实见，也可按补测编号选用已保存访问补交。
3. 对真实实见做在场确认/受理；选择一份已受理实见 **确认左右图可比**（记录观察条件，条件不一致会提示）；在多份受理结果中 **采用此份** 或 **替换采用**，当前比较只有一份采用能结清原缺项，历史份与全部结果均可查回。
4. 接手人按原结论领取复跑：确认被正式撤销后，旧领取在开始前被闸门阻断；可凭重新确认的符合条件实见在原领取下继续，或结束原领取并从明确关联的新比较重新领取。
5. 为新结果建立带 `linkedFromComparisonId` 的关联新比较；再次从旧对领取时，界面会区分“原已受理结果可查回”与“该侧尚缺本次证明”，不因操作顺序拒绝真正的补测。

自检脚本（位于仓库外的临时目录，不随仓库发布）用 Playwright 复刻了两位值班人、双标签、跨标签存储与高程图请求计数的完整长场景；`npm run build` 与 `npm run preview` 下均通过。

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `bundle-audit-desk:entries` 这一项，或调用 `resetModule(模块)`。
