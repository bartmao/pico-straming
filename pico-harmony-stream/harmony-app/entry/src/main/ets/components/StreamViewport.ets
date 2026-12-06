import { webview } from '@kit.ArkWeb';
import { EyeMode } from '../model/PicoTypes';

@Component
export struct StreamViewport {
  @Prop @Watch('onWsUrlChange') wsUrl: string = '';
  @Prop @Watch('onEyeModeChange') eyeMode: EyeMode = 'left';
  @Prop touchEnabled: boolean = true;

  onTap: (nx: number, ny: number) => void = () => {};
  onSwipe: (nx1: number, ny1: number, nx2: number, ny2: number, durationMs: number) => void = () => {};

  private webController: webview.WebviewController = new webview.WebviewController();
  private pageReady: boolean = false;
  private viewWidth: number = 1;
  private viewHeight: number = 1;
  private downX: number = 0;
  private downY: number = 0;
  private downTime: number = 0;

  @State private rippleX: number = 0;
  @State private rippleY: number = 0;
  @State private showRipple: boolean = false;
  private rippleTimer: number = -1;

  private syncPlayer(): void {
    if (!this.pageReady) {
      return;
    }
    this.webController.runJavaScript(`window.picoPlayer && window.picoPlayer.setEyeMode('${this.eyeMode}')`).catch(() => {});
    if (this.wsUrl) {
      const safeUrl = this.wsUrl.replace(/'/g, '');
      this.webController.runJavaScript(`window.picoPlayer && window.picoPlayer.connect('${safeUrl}')`).catch(() => {});
    }
  }

  onWsUrlChange(): void {
    this.syncPlayer();
  }

  onEyeModeChange(): void {
    if (!this.pageReady) {
      return;
    }
    this.webController.runJavaScript(`window.picoPlayer && window.picoPlayer.setEyeMode('${this.eyeMode}')`).catch(() => {});
  }

  private triggerRipple(x: number, y: number): void {
    this.rippleX = x;
    this.rippleY = y;
    this.showRipple = true;
    if (this.rippleTimer !== -1) {
      clearTimeout(this.rippleTimer);
    }
    this.rippleTimer = setTimeout(() => {
      this.showRipple = false;
      this.rippleTimer = -1;
    }, 320);
  }

  aboutToDisappear(): void {
    if (this.rippleTimer !== -1) {
      clearTimeout(this.rippleTimer);
    }
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Web({ src: $rawfile('stream_player.html'), controller: this.webController })
        .width('100%')
        .height('100%')
        .javaScriptAccess(true)
        .domStorageAccess(true)
        .mediaPlayGestureAccess(false)
        .mixedMode(MixedMode.All)
        .backgroundColor('#070A12')
        .onPageEnd(() => {
          this.pageReady = true;
          this.syncPlayer();
        })

      // Touch-to-Pico coordinate overlay
      if (this.touchEnabled && this.wsUrl.length > 0) {
        Column()
          .width('100%')
          .height('100%')
          .backgroundColor(Color.Transparent)
          .onAreaChange((_oldVal: Area, newVal: Area) => {
            const w = Number(newVal.width);
            const h = Number(newVal.height);
            if (w > 0) this.viewWidth = w;
            if (h > 0) this.viewHeight = h;
          })
          .onTouch((event: TouchEvent) => {
            if (!event.touches || event.touches.length === 0) {
              return;
            }
            const t = event.touches[0];
            if (event.type === TouchType.Down) {
              this.downX = t.x;
              this.downY = t.y;
              this.downTime = Date.now();
            } else if (event.type === TouchType.Up) {
              const dx = t.x - this.downX;
              const dy = t.y - this.downY;
              const dist = Math.sqrt(dx * dx + dy * dy);
              const nx1 = Math.max(0, Math.min(1, this.downX / this.viewWidth));
              const ny1 = Math.max(0, Math.min(1, this.downY / this.viewHeight));
              const nx2 = Math.max(0, Math.min(1, t.x / this.viewWidth));
              const ny2 = Math.max(0, Math.min(1, t.y / this.viewHeight));

              this.triggerRipple(t.x, t.y);
              if (dist < 14) {
                this.onTap(nx2, ny2);
              } else {
                const dur = Math.max(100, Math.min(800, Date.now() - this.downTime));
                this.onSwipe(nx1, ny1, nx2, ny2, dur);
              }
            }
          })
      }

      if (this.showRipple) {
        Circle({ width: 32, height: 32 })
          .fill('#446C9BFF')
          .stroke('#99C2FF')
          .strokeWidth(2)
          .position({ x: this.rippleX - 16, y: this.rippleY - 16 })
          .hitTestBehavior(HitTestMode.None)
      }

      if (this.wsUrl.length === 0) {
        Column({ space: 10 }) {
          LoadingProgress()
            .width(36)
            .height(36)
            .color('#5B8CFF')
          Text('正在局域网自动发现 Pico 串流服务...')
            .fontSize(14)
            .fontColor('#B8C7E8')
          Text('请确保手机与电脑/Pico 在同一 Wi-Fi，且桥接服务已启动')
            .fontSize(12)
            .fontColor('#7483A3')
        }
        .padding(20)
        .borderRadius(14)
        .backgroundColor('#CC0E1424')
      }
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#070A12')
    .clip(true)
  }
}
