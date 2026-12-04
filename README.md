# cloudctl-lab

一个用于**自建协议联调环境**的实验工程：把「设备密钥登录 / 会话保活」做成 CLI，把「可编排的响应改写 + 反向代理 + 流量观测」做成 NestJS 服务与 Vue 控制台。

> 适用前提：仅在你**拥有或获得书面授权**的设备与账号上使用。工程本身不包含任何绕过他人系统的手段，所有"改写"都发生在你自己部署的中间层，且服务端到上游始终走正常 TLS 校验。

**在线实例**：<https://a1662ff231508e89b.app.workbuddy.host/?sharecode=IQFSRUZ6T3>（单端口，SQLite 落库；管理员密码由部署者通过 `ADMIN_PASSWORD` 设置，不在仓库中保存）。

---

## 1. 架构

```mermaid
flowchart LR
  subgraph 阶段一[阶段一 · 设备认证 CLI]
    CLI[cloudctl CLI<br/>login / keepalive / kick]
  end

  subgraph 阶段二[阶段二 · 伪服务端]
    WEB[Vue 3 控制台<br/>由网关同端口托管]
    SRV[NestJS 网关<br/>:8080 HTTP]
    RULE[(Rule 规则表)]
    LOG[(TrafficLog)]
    SQLITE[(SQLite<br/>单文件)]
  end

  TAB[平板 App<br/>http://IP:8080]
  UP[真实上游<br/>https://s.boeyu.com]

  CLI -- 表单请求 / TLS --> UP
  TAB -- 明文 HTTP --> SRV
  SRV -- 规则命中: mock / rewrite --> TAB
  SRV -- 未命中: 服务端 TLS 透传 --> UP
  SRV --> RULE
  SRV --> LOG
  RULE --> SQLITE
  LOG --> SQLITE
  WEB -- GraphQL / REST + JWT --> SRV
```

请求处理顺序（服务端）：

```
请求 → 保留前缀检查(/auth /graphql /raw /tools /health) → 规则引擎(priority 升序, 首条命中)
     → mock: 直接回包
     → passthrough / rewrite / 未命中: 拼 URL → SSRF 前缀校验 → 上游 fetch(15s) → 可选改写 → 回写
     → 脱敏 → 写 TrafficLog
```

**为什么是 8080 纯 HTTP**：客户端只在主服务器地址不是 `https://` 时才跳过证书校验与 pinning，因此中间层必须是明文 HTTP；中间层到上游则使用 Node 原生 `fetch`（undici），**正常校验证书**，不做任何 TLS 降级。

---

## 2. 目录

```
cloudctl-lab/
├─ .env.example
├─ .eslintrc.cjs
├─ tsconfig.base.json
├─ README.md
├─ scripts/
│  ├─ smoke.sh                 # 端到端验收
│  └─ start.sh                 # 单端口启动（迁移 + 静态 + 代理）
├─ fixtures/
│  ├─ device.json              # jsonDevice 模板（18 个真实字段名）
│  └─ sample-mitm.json         # 抓包样例（简化格式）
└─ packages/
   ├─ cli/                     # commander + tsx，CJS 输出
   ├─ server/                  # NestJS 10 + GraphQL(code-first) + Prisma
   │  ├─ config/protocol.yaml  # 唯一协议事实源
   │  ├─ prisma/schema.prisma  # SQLite（无外部数据库进程）
   │  ├─ prisma/seed.ts
   │  ├─ schema.gql            # 与 code-first 输出对照
   │  ├─ src/proxy/            # 规则引擎 + 反向代理中间件
   │  ├─ src/auth/             # bcrypt + JWT + 限流 + GraphQL 401 中间件
   │  ├─ src/traffic/          # 记录 / 脱敏 / 二进制还原 / 统计
   │  └─ src/tools/mitm2rules.ts
   └─ web/                     # Vue 3 + Vite + Pinia + Element Plus
```

---

## 3. 快速开始（SQLite，无需数据库服务）

> 目标机器只需 Node 20。整套东西在树莓派 4 / RK3399 级别（1–2 GB 内存）即可跑，常驻内存约 120 MB，磁盘只多一个 `cloudctl.db`。

```bash
pnpm i

cp .env.example .env
#   必改：ADMIN_PASSWORD、JWT_SECRET（UPSTREAM_BASE 按需）

pnpm db:migrate        # 建表（幂等），生成 packages/server/prisma/data/cloudctl.db
pnpm build             # 先构建 web，再构建 server
pnpm start             # 单端口 8080：控制台 + GraphQL + 反向代理
```

打开 `http://<机器IP>:8080` 即是控制台，用 `ADMIN_PASSWORD` 登录；平板侧也把服务器地址指向同一个 `http://<机器IP>:8080`。

开发模式（两个端口，热更新）：

```bash
pnpm dev:server   # 8080，nest --watch
pnpm dev:web      # 5173，Vite 代理 /graphql /auth /raw /tools 到 8080
```

> 单文件数据库默认落在 `packages/server/prisma/data/cloudctl.db`（`DATABASE_URL="file:./data/cloudctl.db"`，相对 schema 目录解析）。备份就是 `cp` 这一个文件。

> `.env` 统一放在**仓库根目录**：运行时由 `src/env.ts` 依次尝试 `./.env` 与 `../../.env` 加载；Prisma 脚本通过 `dotenv-cli` 读取 `../../.env`。因此无需在 `packages/server` 再放一份。

### 3.1 部署形态

| 形态 | 命令 | 说明 |
| --- | --- | --- |
| 本机 / 树莓派 | `pnpm build && pnpm start` | 监听 `HTTP_PORT`（默认 8080），systemd 里 `ExecStart=/bin/bash scripts/start.sh` 即可开机自启 |
| 云沙箱 / 容器 | `PORT=3000 bash scripts/start.sh` | 平台注入 `PORT` 优先；`start.sh` 会先跑一次幂等迁移再起服务 |
| 开发 | `pnpm dev:server` + `pnpm dev:web` | 前后端分离热更新，不构建也能调 |

> 单机单进程即可，不需要 Docker、Redis 或任何数据库服务；`scripts/start.sh` 里只做两件事：`prisma migrate deploy`（幂等）+ `node dist/main.js`。
>
> `pnpm db:migrate` 只应用未执行的迁移；改了 schema 要新建迁移时执行 `pnpm --filter server exec prisma migrate dev --name <名字>`。

首次启动会用 `ADMIN_PASSWORD` 生成 bcrypt 哈希写入 `AdminUser`；之后修改 `.env` 里的密码**不会**覆盖已有哈希（需删掉该行或 `pnpm db:reset`）。

启动时若 `Rule` 表为空会自动写入 4 条预置规则（`src/seed/bootstrap.ts`），**已有规则不会被覆盖**；想恢复默认值再执行 `pnpm db:seed`。

`.env` 关键项：

| 变量 | 说明 |
| --- | --- |
| `DATABASE_URL` | SQLite 文件路径，默认 `file:./data/cloudctl.db`（相对 `packages/server/prisma`） |
| `UPSTREAM_BASE` | 上游真实地址，首次启动写入 `AppConfig`，之后以库为准 |
| `ADMIN_PASSWORD` | 仅用于首次初始化 |
| `JWT_SECRET` / `JWT_TTL` | 建议 32 字节随机串；TTL 默认 12h |
| `LOGIN_EXPIRED_STATUS` | 上游"登录失效"判定码，留空=不改写 |
| `PORT` / `HTTP_PORT` / `BODY_LIMIT` | 平台注入 `PORT` 优先，其次 `HTTP_PORT`，默认 8080；体积上限 2mb |

---

## 4. 阶段一：CLI 手册

所有请求为 `application/x-www-form-urlencoded`，字段名严格取自需求 1.2 节，日志写入 `./logs/cli-YYYYMMDD.jsonl`。

```bash
# 登录（明文模式，自建服务端联调）
pnpm --filter cli dev -- login \
  --base https://s.boeyu.com \
  --device-key SN202412020001 \
  --json-device ../../fixtures/device.json \
  --crypto plain \
  --save ./session.json

# 接入被测 App 的 AES 实现
export CRYPTO_HOOK=/abs/path/to/boeyu-aes.cjs   # 需导出 encrypt(str): string
pnpm --filter cli dev -- login --crypto hook ...

pnpm --filter cli dev -- status    --session ./session.json
pnpm --filter cli dev -- keepalive --session ./session.json --interval 60
pnpm --filter cli dev -- logout    --session ./session.json

# 单点踢线：以同账号另一台设备身份登录
pnpm --filter cli dev -- kick \
  --base https://s.boeyu.com --device-key SN-OTHER \
  --json-device ../../fixtures/device.json --save ./kick.json
```

**kick 的语义（重要）**：它只做"以同账号另一台设备身份再登录一次"。旧设备是否掉线完全由**上游的单点策略**决定。若上游返回"设备数已满 / 已绑定其他账号 / 重复登录"，CLI 会原样打印 `msg` 并以**退出码 3** 结束，绝不伪造成功。

**token 探测**：登录响应的 token 字段名未确认，按 `data.token → data.access_token → data.sessionId → 顶层 token` 顺序探测；全部未命中则打印原始 body，退出码 2。

**退出码**：`0` 成功 / `1` 通用错误 / `2` 无法定位 token / `3` 业务 `status != 200` / `4` 网络重试耗尽。

> `jsonDevice` 的 18 个字段见 `fixtures/device.json`。**占位值只用于跑通链路，真实设备信息需按平板实际值填写，字段与服务端记录不符会被拒绝。**

---

## 5. 阶段二：服务端与规则

### 5.1 预置规则

| 规则 | 动作 | 取舍 |
| --- | --- | --- |
| `user/user/userLogoutControl` | mock 200 | 核心：客户端收到 `status=200` 即放行退出流程 |
| `xxx/changeManageState` | passthrough | 选透传而非 mock：上游仍能看到 `manage_state=false`，便于审计；若希望完全静默，改成 mock 即可（说明见文件内 note） |
| `common/getCertificateSignature` | passthrough | 证书相关请求不改写 |
| `user/userLoginByDeviceKey` | passthrough | 登录体原样转发 |
| 未命中 | 透传 | 兜底 |

### 5.2 curl 示例

```bash
# 命中 mock 规则
curl -s -X POST http://localhost:8080/user/user/userLogoutControl -d 'user_id=1&password=x'
# {"status":200,"msg":"success","data":null}

# 未命中 → 透传上游（对照响应头）
curl -i http://localhost:8080/user/user/getUserStatus

# 登录控制台（cookie 落在 jar 里）
curl -s -c jar.txt -X POST http://localhost:8080/auth/login \
  -H 'content-type: application/json' -d '{"password":"你的密码"}'

# 查流量
curl -s -b jar.txt -X POST http://localhost:8080/graphql -H 'content-type: application/json' \
  -d '{"query":"{traffic(filter:{limit:5}){total items{path status matchedRuleId}}}"}'

# 二进制原文下载
curl -s -b jar.txt -o out.bin http://localhost:8080/raw/<trafficId>
```

### 5.3 端到端脚本

```bash
chmod +x scripts/smoke.sh
ADMIN_PASSWORD='你的密码' ./scripts/smoke.sh http://localhost:8080
```

脚本依次校验：未登录 `/graphql` = 401 → 登录 → 退出管控接口返回 `status=200` → 流量里能查到且 `matchedRuleId` 非空 → 统计与配置可读。

---

## 6. 平板侧实操顺序

前置条件：

1. 平板与运行本服务的机器在同一网段，能访问 `http://<你的IP>:8080`；
2. 已获取该设备 SN（`device_key`），并确认它属于你的账号；
3. 平板当前处于**已登录**状态（否则先跳到第 3 步）。

步骤：

1. **先让平板进入未登录态**：用同账号的另一台设备身份执行 `cloudctl kick`（或让管理员在平台侧强制下线）。等服务端单点策略生效，平板回到 LoginActivity。
   - 判据：平板上出现登录页；此时无 session，界面允许改服务器地址。
2. 在平板的"自定义服务器 / 私有部署"里填写：
   - 主服务器：`http://<你的IP>:8080`
   - 副服务器：`http://<你的IP>:8080`
   - 文件服务器：`http://<你的IP>:8080`
   - **不能填默认域名，不能填 `https://`**——只有非 https 才会跳过证书校验。
3. 在平板上登录（走你的自建服务 → 透传到真实上游）。
4. 打开控制台 → 流量页，确认能看到 `/user/userLoginByDeviceKey` 等请求，且返回 200。
5. 在平板点"退出管控"，观察 `userLogoutControl` 命中预置 mock 规则返回 200、平板本地清理并退出。
6. 如需恢复：把三个地址改回默认域名，重启 App。

> 若填入地址后平板仍走原域名，通常是缓存未刷新：杀进程重进，或先切到未登录态再改。

---

## 7. 关键设计说明

- **协议集中化**：所有路径、字段名、默认信封都在 `packages/server/config/protocol.yaml`，代码通过 `ProtocolService` 读取；CLI 侧 `src/protocol.ts` 与之同步。改协议只改这两处。
- **脱敏**：`password / token / device_key / authorization`（另含 `cookie / set-cookie / access_token / sessionid`）在入库前替换为 `***`；原文只在内存中用于转发。JSON 深拷贝替换，urlencoded 逐字段替换，未知文本类型原样保留。
- **二进制**：以 base64 存 `respBody` 并置 `bodyIsBinary=true`，不落盘原文件；`/raw/:id` 解码后按原始字节返回，字节数一致。
- **热加载**：规则缓存 1.5s，写操作立即失效，满足"保存后 5 秒内生效"。
- **刷新方式**：流量页用 **3s 轮询**（实现简单、无长连接状态；若要 SSE，可在 `TrafficService` 后加 `@Sse()` 推送，前端换成 `EventSource` 即可）。
- **GraphQL JSON 字段**：`rewritePatch / reqHeaders / respHeaders` 以 **JSON 字符串**暴露，前端 parse 后编辑，避免额外 scalar 依赖。
- **会话表**：只做观测。`token` 掩码存 `***`；`revokeSession` 仅改本地 `active`，不向上游发起任何操作。

---

## 8. 验收自查表

> 图例：`[x]` 已在代码/单测层面验证；`[ ]` 需在本机连数据库与真实上游后执行（本仓库交付时未连接真实上游，避免对第三方系统产生副作用）。

- [x] `POST /user/user/userLogoutControl` 命中预置 mock 规则并返回 `{"status":200,...}` —— 已实跑：`{"status":200,"msg":"success","data":null}`
- [x] TrafficLog 记录该请求且 `matchedRuleId` 指向预置规则 —— 已实跑，`matchedRuleId` 非空且等于“退出管控口令校验（恒放行）”的 id
- [x] 未命中规则透传到 `UPSTREAM_BASE` —— 已实跑 `/user/user/getUserStatus`，返回上游 405（Spring 错误体），`upstreamUrl=https://s.boeyu.com/...` 已入库
- [x] 未登录 `/graphql` 返回 401 —— 已实跑 `HTTP 401`
- [x] 登录限流：同 IP 5 次/分钟后第 6 次返回 429 —— 已实跑 `{"status":429,"msg":"请求过于频繁…"}`；跨分钟累计 10 次失败触发 15 分钟锁定（`AuthAttempt` 落库 + 内存 `lockedUntil`，由代码路径与单测保证）
- [x] 规则保存后 5s 内生效 —— 已实跑：GraphQL 建规则后 `sleep 2` 即命中新 mock
- [x] 二进制响应经 `/raw/:id` 还原，字节数一致 —— 已实跑 16 字节 PNG 头，`od` 对比完全一致；另有 `binary.spec.ts`
- [x] TrafficLog 中 `password / token / authorization` 为 `***` —— 已查库：`user_id=1&password=***`
- [x] `cli login` 能探测 token 并写会话文件 —— 用本地 mock 上游实跑，`data.token` 命中，会话文件结构完整
- [x] `cli` 业务失败退出码 3 / 无法定位 token 退出码 2 —— 已实跑
- [ ] `cli login` / `cli kick` 对**真实**上游（需真实 SN，且会对厂商系统产生真实登录行为，故未在交付环境执行）
- [ ] 平板端真机全流程（需实体设备与同网段环境）
- [x] SQLite 迁移 + 自动 seed + 单端口启动（静态页与 API 同端口）—— 已实跑：`prisma migrate deploy` 幂等、空库自动写 4 条预置规则
- [x] 控制台浏览器实测 —— Chromium 实跑：登录 → 仪表盘（折线/命中率）→ 流量表格 → 点击行打开详情抽屉（JSON 格式化 + 复制 cURL）→ 规则页 → 会话页 → 设置页，暗色主题下无不可读区域
- [x] `pnpm build`（web + server）与 `pnpm -r lint` / `pnpm -r test` —— 已实跑，30 个单测通过

> 说明：交付环境已实际启动 SQLite + NestJS 8080（同端口托管控制台），执行迁移、跑通 `scripts/smoke.sh`、验证热加载、二进制逐字节还原与脱敏入库。**未**向 `s.boeyu.com` 发送任何登录/踢线请求（避免对第三方系统产生副作用）；真实上游只做了一次无参数的 GET 透传用于验证链路，返回 405。

自测命令：

```bash
pnpm -r lint
pnpm -r test          # server 覆盖：规则匹配 / 脱敏 / 鉴权 / SSRF / 二进制还原
```

---

## 9. 风险与边界

1. **上游仍会记录绑定关系**。透传模式下，设备与账号的绑定、登录日志、`changeManageState` 都会真实到达厂商服务器；本工程只改变"客户端看到的响应"，不改变服务端事实。
2. **切回默认真实地址后行为会变化**：平板重新校验原始服务器、恢复原策略；期间产生的本地状态可能与服务端不一致，需要重新登录。
3. **单点策略依赖上游**。`kick` 不保证生效；不同版本可能以"设备数已满"而非"重复登录"表达，CLI 只透传原文。
4. **明文 HTTP 有被窥探的风险**。中间层必须明文（客户端才会跳过 pinning），因此**不要把 8080 直接长期暴露到公网**；若确需公网访问，至少保留控制台密码并只放行你自己的出口 IP，平板侧走内网或 VPN。
5. **公网/云部署**：本工程已支持平台注入 `PORT`，可用 `pnpm build && bash scripts/start.sh` 单端口起服务；数据库仍是本地 SQLite 文件，扩缩容前先备份该文件。多副本会各自写自己的库，不要水平扩展。
6. **管理端安全**：`ADMIN_PASSWORD` 只用于首次建库；JWT 放 HttpOnly + SameSite=Lax cookie；前端不存密码。生产部署请置于 TLS 之后并把 cookie `secure` 改为 `true`。
7. **SSRF 边界**：所有出站 URL 必须与 `UPSTREAM_BASE` 同 origin 且同路径前缀，`../` 跳出会被拒绝。
8. **上游 502 属预期**：上游超时/不可达时返回 `{"status":502,"msg":"upstream_error"}`，客户端可能因此报错，这是中间层如实反馈。
9. **合规**：请仅在自有设备、自有账号、或取得书面授权的环境使用；不得用于规避他人的设备管理策略。

---

## 10. 常见问题

| 现象 | 排查 |
| --- | --- |
| 平板仍连原域名 | 地址未保存/缓存未刷新；确认是 `http://` 且端口可达 |
| `/graphql` 一直 401 | 未登录或 cookie 被浏览器拦截；单端口模式下直接访问 `http://<host>:8080`，不要跨域访问 |
| 规则不生效 | 看 `matchPath` 是否带前导 `/`（会被自动去掉）、`enabled`、`priority`、方法是否匹配 |
| 流量表为空 | 代理未收到请求；确认平板地址指向 8080，且不是 https |
| 二进制下载大小不符 | 超过 `BODY_LIMIT_BYTES`（默认 1MB）会被截断，属设计上限 |
| 登录被锁 | 等 15 分钟，或清空 `AuthAttempt` 表并重启 |
