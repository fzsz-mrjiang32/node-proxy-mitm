# getUserStrategy 策略模型（客户端逆向 + 编辑器实现）

> 来源：`云管控_3.192.0.apk`（14 MB，classes.dex 7.9 MB）反编译。
> 关键类：`com.boeyu.launcher.manage.control.ServerSafePolicy`（响应模型）、
> `ComSwitch`（组件码表）、`SafeController`（策略落地）、`UrlConstants`（接口表）。
> 本文件是控制台「策略编辑器」的字段依据，代码侧对应 `packages/server/src/strategy/strategy-schema.ts`。

## 1. 接口

| 用途 | 路径 | 鉴权 |
|---|---|---|
| 安全策略（登录后） | `POST user/user/getUserStrategy` | 带 token |
| 初始化策略（登录前） | `POST platformUser/getUserStrategyNoToken` | 无 token |

两者返回同一结构：`{ status, msg, data }`，`data` 反序列化为 `ServerSafePolicy`。

其他相关接口（同一套信封）：

| 用途 | 路径 |
|---|---|
| 用户状态 | `user/user/getUserStatus` |
| 设备状态 | `user/user/selectDeviceState` |
| 设备策略（时段） | `common/selectUseTimeByDevice` |
| 退出管控校验 | `user/user/userLogoutControl` |
| 上报设备信息 | `user/uploadDeviceInfo` |

## 2. 身份字段（客户端视角）

客户端**没有任何字段叫 deviceKey 的业务主键**，实际是三条线索：

| 线索 | 来源 | 形态 | 说明 |
|---|---|---|---|
| `userName` | 登录/状态响应 | `FZ4779118240` 这类账号 | 稳定的账号标识，真人姓名在 `name` / `realName` |
| `userId` / `uid` | 登录/状态响应 | 32 位 hex | 平台内部 uid |
| `deviceId` | `ApiManager.getDeviceId()` | **16 位大写 hex** | `MD5-16("S_"+serial)` 之类派生，非加密 |
| `device_key` / `deviceKey` 参数 | 请求参数 | RSA 密文（1024bit，~172 字符 base64） | **不能反查、不能当身份展示** |

`SafeController.getDeviceId(ctx)` 返回的就是那个 16 位 hex；`device_key` 参数在部分接口被替换成密文。

> 结论（F13 落地的规则）：**用户名是唯一主键**，`uid` 与 16 位 `deviceId` 作辅助线索，
> 加密 `deviceKey` 一律不落库（见 `persistableDeviceKey`）。

## 3. `ServerSafePolicy` 字段表

15 个顶层字段。**键名大小写与客户端 Gson 字段逐字一致，改名即失效。**

| 字段 | 类型 | 说明 |
|---|---|---|
| `strategy` | object | 策略主体（见下） |
| `strategySoftwareRule` | object | 软件规则（安装/通知/浏览器白名单等） |
| `strategySoftware` | object[] | 绑定应用（应用市场下发） |
| `strategySoftwareWhiteList` | object[] | 应用联网白名单 |
| `strategyBrowserWhiteList` | object[] | 浏览器时段白名单 |
| `strategyComponents` | object[] | 微信/QQ/钉钉二级功能开关 |
| `strategyDeviceInterface` | object | 设备接口开关串 |
| `orderTask` | object | 单次定时任务 |
| `repeatTimeTask` | object | 重复定时任务 |
| `softwareTime` | object | 应用可用时段 |
| `stockade` | object | 电子围栏 |
| `desktopTheme` | object | 桌面主题与图标 |
| `randomNum` | long | **变更戳**：不变则客户端认为策略没变 |
| `originalInterfaceList` | string | 原始接口清单 |
| `boeyuInputList` | string[] | 输入法清单 |

### 3.1 `strategy`

`strategyId` / `strategyName` / `strategyType` / `dependentName` / `otherUrl` /
`machineBindFlag`(Integer) / `parentBindState` / `deviceShutdown`

`deviceShutdown`：`actionType`、`startTime`、`endTime`、`workingDay`、`state`（2=关闭，1=开启）

### 3.2 `strategySoftwareRule`

`defaultDesktopPackageName`、`defaultBrowser`、`defaultInputtingMethod`、`defaultVideoPlayer`、
`defaultOpenSoftwarePackageName`、`superPackageName`、`persistentPackageName`、
`prohibitOpenSoftwarePackageName`、`installWhitePackageName`、`installSourcePackageName`、
`notifyPackageName`、`notifyBlackPackageName`、`bluetoothWhiteList`、`whiteWifiMacList`、
`systemBrowserUrlWhiteList`、`preferenceCustom`、`networkMode`(Integer，默认 1)

### 3.3 `strategySoftware[]`（绑定应用）

`packageName`、`name`、`insideName`、`softwareId`、`versionName`、`versionCode`、`versionDetails`、
`url`、`localUrl`、`otherUrl`、`md5`、`logo`、`size`(long)、`info`、
`autoRun`、`isAutoInstall`、`hideState`、`deskState`、`lockVersion`、`recommend`、`downloadNum`

### 3.4 `strategySoftwareWhiteList[]`

`packageName`、`isDisableNetwork`(bool)、`whiteList`（放行的域名/地址串）

### 3.5 `strategyBrowserWhiteList[]`

`whiteUrlList`、`useStartTime`、`useEndTime`（`HH:mm:ss`）

### 3.6 `strategyComponents[]`（组件开关）

`StrategyComponentId`（**首字母大写**）、`appName`、`componentCode`、`state`

- `appName` 只认三个中文名：`微信` / `QQ` / `钉钉`（`ComSwitch.getAppIdByAppName`）
- `componentCode` 是"该应用下启用的组件 id 逗号串"，例如 `1001,1002`
- `state` 是字符串，历史上有 `"1"` / `"0"` / `"true"` / `"false"` 四种写法
- 客户端把它落成 `disabledComs` 执行：**state=1 表示禁用该功能**

### 3.7 组件码表（ComSwitch，23 个）

| id | 应用 | 功能 |
|---|---|---|
| 1001 | 微信 | 朋友圈 |
| 1002 | 微信 | 视频号 |
| 1003 | 微信 | 直播 |
| 1004 | 微信 | 扫一扫 |
| 1005 | 微信 | 摇一摇 |
| 1006 | 微信 | 看一看 |
| 1007 | 微信 | 搜一搜 |
| 1008 | 微信 | 附近 |
| 1009 | 微信 | 购物 |
| 1010 | 微信 | 游戏 |
| 1011 | 微信 | 小程序 |
| 2001 | QQ | 空间好友动态 |
| 2002 | QQ | 近场快传 |
| 2003 | QQ | 直播 |
| 2004 | QQ | 扫一扫 |
| 2005 | QQ | 公众号 |
| 2006 | QQ | 内置浏览器 |
| 2007 | QQ | 小世界 |
| 2008 | QQ | 小程序 |
| 3001 | 钉钉 | 好友/圈子 |
| 3002 | 钉钉 | 看一看 |
| 3003 | 钉钉 | 小程序 |
| 3004 | 钉钉 | 内置浏览器 |

### 3.8 时间与围栏

- `orderTask.orderTaskDetails[]`：`startTime`、`endTime`、`timesState`、`repeatTaskTimesSoftwareLists[]`（`softwarePackageName`、`useTime`）
- `repeatTimeTask`：`timeTaskId`、`repeatDay`、`repeatTimeTaskDetails[].repeatDayTimesList[]`（同上）
- `softwareTime`：`softwareTimeName`、`details[]`（`packageName`、`code`、`cycle`、`time`、`useTime`、`state`、`detailState`、`isFullDay`、`lockWhitePackageName`）
- `stockade`：`stockadeId`、`stockadeDetails[]`（`stockadeDetailId`、`centerLatitude`、`centerLongitude`、`stockadeRadius`、`polygonDetail`、`startTime`、`endTime`、`repeatDay`、`stockadeState`、`detailState`）

### 3.9 `desktopTheme`

`desktopThemeId`、`desktopThemeName`、`desktopThemeTitle`、`layoutId`、`desktopThemeBackground`、
`systemBackground`、`themeBackgroundColor`、`desktopThemeIconNameColor`、`deskWhiteApps`、
`deskBlackApps`、`deskWhiteDirs`、`options`、`appIconSize`、`appTextSize`、
`isLightStatusBar`、`isLightNavigationBar`、`statusBarStyle`(默认 16)、`navigationBarStyle`(默认 16)、
`plusState`(默认 1)、`desktopLayout`、`softwares[]`

`softwares[]`：`desktopThemeSoftwareId`、`desktopThemeSoftwarePackageName`、
`desktopThemeSoftwareInsideName`、`desktopThemeSoftwareCustomName`、
`desktopThemeSoftwareInsideIcon`、`desktopThemeSoftwareCustomIcon`、`desktopThemeId`、
`className`、`action`、`isControl`、`order`

## 4. 上游三处不一致（编辑器已吸收）

1. `strategyComponents[].StrategyComponentId` 首字母大写 —— 别的字段都是小驼峰，只有它是 PascalCase。
   输入侧兼容 `strategyComponentId`，输出一律写 `StrategyComponentId`。
2. `state` 四种写法（`"1"` / `"0"` / `"true"` / `"false"`）—— 统一归一成 `"1"` / `"0"`。
3. `softwareTime` 既可能是对象，也可能是单元素数组 —— 解析时拍平成对象。

## 5. 生成新策略时的硬约束

| 约束 | 原因 |
|---|---|
| `randomNum` 必须换值 | 客户端用它判断策略是否变化，不变就不重新应用 |
| `strategySoftwareRule.networkMode` 不能缺 | 客户端是 `Integer`，缺省拿到 `null` 会空指针 |
| `strategyComponents[].appName` 必须是中文三名 | `getAppIdByAppName` 按字符串匹配，写错整个开关失效 |
| `desktopTheme.softwares[].order` 不能重复 | 重复会让桌面图标顺序错乱 |
| `strategySoftware[].packageName` 必填 | 空包名下发后在设备侧无意义 |

## 6. 控制台用法

1. 侧栏「策略」→ 从流量导入（填流量记录 id）或粘贴 JSON；
2. 表单页改字段（组件开关单独一页，按微信/QQ/钉钉分组）；
3. JSON 页可直接改原文，失焦 600ms 后回写表单；
4. 点「生成新策略」→ 服务端规范化 + 换 `randomNum` + 校验，结果在「生成结果」页看差异；
5. 「保存模板」把原稿与草稿一起存库，下次接着改。

接口：`strategyCatalog` / `parseStrategy` / `generateStrategy` / `diffStrategy` /
`strategyFromTraffic` / `strategyTemplates` / `createStrategyTemplate` / `updateStrategyTemplate` /
`deleteStrategyTemplate`。
