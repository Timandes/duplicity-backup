# SMB 局域网发现交互演示

本次为用户要求的可丢弃 demo，不代表产品实现或设计批准。主项目仍只有设计和演示记录；真实网络扫描尚未实现。

## 远程访问

- 已通过 Sites 发布为账号所有者私有页面，可从远程浏览器打开并使用所属 ChatGPT 账号登录。
- [打开交互演示](https://duplicity-smb-discovery-demo-20261231.inquisitivecornbread512.chatgpt.site)
- Site：`appgprj_6b360d153abc8191a4e21dc4adb1e280`。
- 部署：`appgdep_6b360f1ec2f4819182b9b162589438ea`，原生部署工具确认 `succeeded`。
- Site 源码提交：`15a6ed9879c8865ab5300a7f22911d12001d917d`。

## 演示范围

第五个 tab「局域网发现」包含可修改网段与端口、自动发现后完整网段扫描的加速进度、停止、保留结果、重新扫描、选择服务器、预填连接信息和模拟保存 Remote。另提供 Docker bridge 和未发现设备的演示场景。

所有设备均为模拟数据，不发送网络探测，不连接 NAS，不调用产品 API，不上传或保存账号密码。模拟结果和不含凭据的模拟 Remote 元数据在浏览器 sessionStorage 中保留。此行为仅用于演示页面刷新恢复，不是正式产品结果保存实现。

另外四个导入 tab 只提供入口与示意内容，不执行导入。

## 验证

- 本地静态页面 HTTP 200，JavaScript 语法检查通过。
- 实际浏览器验证：自动发现进入网段扫描、扫描完成后保留四个结果、设备地址／端口预填、模拟 Remote 创建成功。
- 验证重新扫描后立即停止仍保留上轮结果，标记为「上次发现」。
- 验证 Docker bridge 场景默认网段留空、空值提示、填写新网段后开始，以及刷新浏览器恢复当前模拟轮次。
- 浏览器错误日志为空。没有进行真实局域网验证。

## 后续编辑

独立 Sites 源码位于项目工作区内 `.superpowers/demos/smb-discovery-20261231/`，被主项目忽略；其独立 Git 仓库使用 `feature/smb-lan-discovery-demo` 分支，包含 `.openai/hosting.json` 和无构建依赖的 `dist/` 静态页面。

后续更新应复用此 Site ID，通过 Sites 的源码读取／写入和发布流程操作，维持私有访问。临时源码凭据未写入本文件、源码或命令行。
