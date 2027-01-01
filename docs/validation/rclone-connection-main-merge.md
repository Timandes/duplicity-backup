# 独立 rclone 连接测试合入主干

## 合并范围

- 主干起点：`3db51fb3dc775a8fb1b10364bf7e14dc1f262e13`，已含 SMB 局域网发现和远端目录选择。
- 功能分支：`feature/rclone-remote-test`，提交 `36dc9d3d75dd30f2f72b7c90388879dedce1b7b2`。
- 用户明确授权本地合并到主干并推送。

## 冲突处理

保留主干的目录浏览、局域网发现、独立 Remote 表单模块与取消请求语义，加入独立测试入口和错误说明。engine 同时提供 browse/test 方法，停止时回收两类操作；网关同时保留发现、目录浏览和测试路由；CI 同时运行目录选择与连接测试的 HTTP/HTTPS 检查。

## 合并结果验证

- `npm test`：275 项，216 通过、59 平台条件跳过、0 失败、0 取消。
- `python3 -m unittest discover -s tests -v`：20/20。
- `npm run build`：web 与 fnOS 构建成功。
- 连接测试、远端目录选择、配置导入、独立应用四组浏览器用例分别以 HTTP 和 HTTPS 运行，8 组全部通过。
- 所有冲突标记已清除，语法检查和 `git diff --check` 通过。

本记录为本地合并验证；远端 CI 状态以此次主干推送对应的工作流为准。
