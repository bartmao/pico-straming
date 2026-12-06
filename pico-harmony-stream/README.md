# Pico 串流鸿蒙手机应用（HarmonyOS NEXT）

包含两部分：
1. `bridge/`：零依赖 Node.js 桥接服务，基于 `pico-webxr-dev` 约定连接 Pico 4（默认 `~/.local/platform-tools/adb` 与 `192.168.31.240:5555`），通过 `adb exec-out screenrecord --output-format=h264 -` 实时抓取 H.264 并封装为 fMP4（绕过 `screencap` 全白限制），同时提供 UDP 8098 自动发现与 ADB 控制接口。
2. `harmony-app/`：HarmonyOS NEXT（API 12，Stage Model，ArkTS）手机应用，打开即通过 UDP 自动发现局域网桥接服务并拉流显示，支持左眼/右眼/双眼视角切换、画面点击/滑动映射、方向键/确认/Home/返回/音量/唤醒、画质切换以及向 Pico 浏览器发送 URL。

## 启动桥接服务

```bash
cd pico-harmony-stream/bridge
node server.mjs
```

- 默认 HTTP / WebSocket 端口：`8099`（环境变量 `PORT` 可改）
- 默认 UDP 自动发现端口：`8098`（环境变量 `DISCOVERY_PORT` 可改）
- 浏览器也可直接访问 `http://<本机局域网IP>:8099/` 预览画面

## 编译运行鸿蒙应用

1. 使用 DevEco Studio 5.0+（HarmonyOS NEXT API 12）打开 `pico-harmony-stream/harmony-app`。
2. 配置自动签名后安装到鸿蒙手机（需与电脑/Pico 在同一 Wi-Fi）。
3. 打开 App 后自动发现并出画面；如路由器拦截广播，可点右上角 `IP` 手动输入桥接电脑局域网 IP。
