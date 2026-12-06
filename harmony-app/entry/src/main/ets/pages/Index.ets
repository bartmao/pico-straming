import { common } from '@kit.AbilityKit';
import { promptAction } from '@kit.ArkUI';
import { DiscoveredBridge, EyeMode, PicoStatus, StreamQuality } from '../model/PicoTypes';
import { DiscoveryService } from '../service/DiscoveryService';
import { PicoControlClient } from '../service/PicoControlClient';
import { StreamViewport } from '../components/StreamViewport';
import { ControlPanel } from '../components/ControlPanel';

@Entry
@Component
struct Index {
  private discovery: DiscoveryService = new DiscoveryService();
  private client: PicoControlClient = new PicoControlClient();
  private statusTimer: number = -1;

  @State private bridgeHost: string = '';
  @State private bridgePort: number = 8099;
  @State private wsUrl: string = '';
  @State private deviceName: string = 'Pico 4';
  @State private picoOnline: boolean = false;
  @State private fps: number = 0;

  @State private eyeMode: EyeMode = 'left';
  @State private quality: StreamQuality = 'standard';
  @State private touchControl: boolean = true;
  @State private panelExpanded: boolean = true;

  @State private showConfigBar: boolean = false;
  @State private manualHostInput: string = '192.168.31.239';
  @State private manualPortInput: string = '8099';

  aboutToAppear(): void {
    const ctx = getContext(this) as common.UIAbilityContext;

    // 1. Try cached bridge first for instant reconnect
    const saved = this.discovery.getSavedBridge(ctx);
    if (saved) {
      this.manualHostInput = saved.host;
      this.manualPortInput = String(saved.httpPort);
      this.connectToBridge(saved.host, saved.httpPort, saved.deviceName, false);
    }

    // 2. Start UDP auto-discovery in parallel
    this.discovery.start((found: DiscoveredBridge) => {
      if (this.bridgeHost !== found.host || this.bridgePort !== found.httpPort || !this.wsUrl) {
        this.connectToBridge(found.host, found.httpPort, found.deviceName, true);
      }
    });

    this.statusTimer = setInterval(() => {
      this.pollStatus();
    }, 3000);
  }

  aboutToDisappear(): void {
    this.discovery.stop();
    if (this.statusTimer !== -1) {
      clearInterval(this.statusTimer);
      this.statusTimer = -1;
    }
  }

  private async connectToBridge(
    host: string,
    port: number,
    name: string,
    persist: boolean
  ): Promise<void> {
    this.client.setEndpoint(host, port);
    const status = await this.client.fetchStatus();
    if (!status) {
      return;
    }

    this.bridgeHost = host;
    this.bridgePort = port;
    this.manualHostInput = host;
    this.manualPortInput = String(port);
    this.wsUrl = this.client.getWsUrl();
    this.applyStatus(status, name);

    if (persist) {
      const ctx = getContext(this) as common.UIAbilityContext;
      this.discovery.saveBridge(ctx, host, port);
    }
  }

  private async pollStatus(): Promise<void> {
    if (!this.bridgeHost) {
      return;
    }
    const status = await this.client.fetchStatus();
    if (status) {
      this.applyStatus(status, this.deviceName);
    } else {
      this.picoOnline = false;
    }
  }

  private applyStatus(status: PicoStatus, fallbackName: string): void {
    this.deviceName = status.model || fallbackName;
    this.picoOnline = status.online;
    this.fps = status.fps;
    this.quality = status.quality;
  }

  private toast(msg: string): void {
    try {
      promptAction.showToast({ message: msg, duration: 1500 });
    } catch {}
  }

  private cycleEyeMode(): void {
    if (this.eyeMode === 'left') {
      this.eyeMode = 'right';
    } else if (this.eyeMode === 'right') {
      this.eyeMode = 'both';
    } else {
      this.eyeMode = 'left';
    }
  }

  private eyeLabel(): string {
    if (this.eyeMode === 'left') return '左眼';
    if (this.eyeMode === 'right') return '右眼';
    return '双眼';
  }

  private async cycleQuality(): Promise<void> {
    let next: StreamQuality = 'standard';
    if (this.quality === 'smooth') next = 'standard';
    else if (this.quality === 'standard') next = 'hd';
    else next = 'smooth';

    const res = await this.client.setQuality(next);
    if (res.ok) {
      this.quality = next;
      this.toast(`画质已切换为 ${this.qualityLabel()}`);
    }
  }

  private qualityLabel(): string {
    if (this.quality === 'smooth') return '流畅';
    if (this.quality === 'hd') return '高清';
    return '标清';
  }

  build() {
    Column() {
      // Top status & quick switch bar
      Row({ space: 8 }) {
        Row({ space: 6 }) {
          Circle({ width: 9, height: 9 })
            .fill(this.picoOnline ? '#35D07F' : '#F59E0B')
          Text(this.picoOnline ? `${this.deviceName} · ${this.fps}fps` : '搜索 Pico...')
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor('#E8F0FF')
            .maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
        }
        .layoutWeight(1)

        Button(this.eyeLabel())
          .fontSize(12)
          .fontColor('#DCE8FF')
          .backgroundColor('#1B263F')
          .borderRadius(8)
          .height(30)
          .onClick(() => this.cycleEyeMode())

        Button(this.qualityLabel())
          .fontSize(12)
          .fontColor('#DCE8FF')
          .backgroundColor('#1B263F')
          .borderRadius(8)
          .height(30)
          .enabled(this.wsUrl.length > 0)
          .onClick(() => {
            this.cycleQuality();
          })

        Button(this.touchControl ? '触控开' : '触控关')
          .fontSize(12)
          .fontColor('#DCE8FF')
          .backgroundColor(this.touchControl ? '#29498A' : '#1B263F')
          .borderRadius(8)
          .height(30)
          .onClick(() => {
            this.touchControl = !this.touchControl;
          })

        Button('IP')
          .fontSize(12)
          .fontColor('#DCE8FF')
          .backgroundColor(this.showConfigBar ? '#3B6EFF' : '#1B263F')
          .borderRadius(8)
          .height(30)
          .onClick(() => {
            this.showConfigBar = !this.showConfigBar;
          })
      }
      .width('100%')
      .padding({ left: 12, right: 12, top: 8, bottom: 8 })
      .backgroundColor('#0B101D')

      // Optional manual bridge address override
      if (this.showConfigBar) {
        Row({ space: 8 }) {
          TextInput({ text: this.manualHostInput, placeholder: '桥接电脑 IP' })
            .layoutWeight(2)
            .height(36)
            .fontSize(13)
            .fontColor('#FFFFFF')
            .backgroundColor('#141C30')
            .borderRadius(8)
            .onChange((v: string) => {
              this.manualHostInput = v;
            })

          TextInput({ text: this.manualPortInput, placeholder: '端口' })
            .layoutWeight(1)
            .height(36)
            .fontSize(13)
            .fontColor('#FFFFFF')
            .backgroundColor('#141C30')
            .borderRadius(8)
            .onChange((v: string) => {
              this.manualPortInput = v;
            })

          Button('连接')
            .fontSize(13)
            .fontColor('#FFFFFF')
            .backgroundColor('#3B6EFF')
            .borderRadius(8)
            .height(36)
            .onClick(async () => {
              const port = Number(this.manualPortInput) || 8099;
              await this.connectToBridge(this.manualHostInput.trim(), port, 'Pico 4', true);
              this.showConfigBar = false;
            })
        }
        .width('100%')
        .padding({ left: 12, right: 12, bottom: 8 })
        .backgroundColor('#0B101D')
      }

      // Live Pico video viewport
      StreamViewport({
        wsUrl: this.wsUrl,
        eyeMode: this.eyeMode,
        touchEnabled: this.touchControl,
        onTap: (nx: number, ny: number) => {
          this.client.sendTap(nx, ny, this.eyeMode);
        },
        onSwipe: (nx1: number, ny1: number, nx2: number, ny2: number, dur: number) => {
          this.client.sendSwipe(nx1, ny1, nx2, ny2, dur, this.eyeMode);
        }
      })
        .layoutWeight(1)
        .width('100%')

      // Collapse/expand handle for remote control panel
      Row() {
        Text(this.panelExpanded ? '收起控制面板 ▼' : '展开控制面板 ▲')
          .fontSize(12)
          .fontColor('#8FA2C9')
      }
      .width('100%')
      .height(28)
      .justifyContent(FlexAlign.Center)
      .backgroundColor('#0E1526')
      .onClick(() => {
        this.panelExpanded = !this.panelExpanded;
      })

      if (this.panelExpanded) {
        ControlPanel({
          connected: this.wsUrl.length > 0,
          onKey: async (key: string) => {
            const res = await this.client.sendKey(key);
            if (!res.ok) this.toast('按键发送失败');
          },
          onOpenUrl: async (url: string) => {
            const res = await this.client.openUrl(url);
            this.toast(res.ok ? '已在 Pico 浏览器打开' : '打开 URL 失败');
          },
          onRestart: async () => {
            await this.client.restartStream();
            this.toast('正在重启串流');
          }
        })
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#070A12')
  }
}
