@Component
export struct ControlPanel {
  @Prop connected: boolean = false;
  onKey: (key: string) => void = () => {};
  onOpenUrl: (url: string) => void = () => {};
  onRestart: () => void = () => {};

  @State private urlInput: string = 'http://localhost:8090/';
  @State private showUrlBar: boolean = false;

  @Builder
  private actionBtn(label: string, key: string, bg: string = '#1B253B') {
    Button(label)
      .fontSize(13)
      .fontColor('#E8F0FF')
      .backgroundColor(bg)
      .borderRadius(10)
      .height(38)
      .layoutWeight(1)
      .enabled(this.connected)
      .onClick(() => this.onKey(key))
  }

  @Builder
  private dpadBtn(label: string, key: string, accent: boolean = false) {
    Button(label)
      .fontSize(14)
      .fontWeight(accent ? FontWeight.Medium : FontWeight.Normal)
      .fontColor('#FFFFFF')
      .backgroundColor(accent ? '#3B6EFF' : '#1D2942')
      .borderRadius(10)
      .width(46)
      .height(42)
      .enabled(this.connected)
      .onClick(() => this.onKey(key))
  }

  build() {
    Column({ space: 10 }) {
      Row({ space: 12 }) {
        // Left: D-Pad + OK
        Column({ space: 6 }) {
          Row() {
            this.dpadBtn('▲', 'dpad_up')
          }
          Row({ space: 6 }) {
            this.dpadBtn('◀', 'dpad_left')
            this.dpadBtn('确认', 'enter', true)
            this.dpadBtn('▶', 'dpad_right')
          }
          Row() {
            this.dpadBtn('▼', 'dpad_down')
          }
        }
        .alignItems(HorizontalAlign.Center)
        .padding(8)
        .borderRadius(14)
        .backgroundColor('#101728')

        // Right: System & media shortcuts
        Column({ space: 8 }) {
          Row({ space: 8 }) {
            this.actionBtn('Home', 'home', '#26395E')
            this.actionBtn('返回', 'back', '#26395E')
            this.actionBtn('菜单', 'menu')
          }
          .width('100%')

          Row({ space: 8 }) {
            this.actionBtn('音量 +', 'vol_up')
            this.actionBtn('音量 -', 'vol_down')
            this.actionBtn('唤醒', 'wakeup')
          }
          .width('100%')

          Row({ space: 8 }) {
            Button('发网页')
              .fontSize(13)
              .fontColor('#E8F0FF')
              .backgroundColor(this.showUrlBar ? '#3B6EFF' : '#1B253B')
              .borderRadius(10)
              .height(38)
              .layoutWeight(1)
              .enabled(this.connected)
              .onClick(() => {
                this.showUrlBar = !this.showUrlBar;
              })

            Button('重连流')
              .fontSize(13)
              .fontColor('#E8F0FF')
              .backgroundColor('#1B253B')
              .borderRadius(10)
              .height(38)
              .layoutWeight(1)
              .enabled(this.connected)
              .onClick(() => this.onRestart())

            this.actionBtn('息屏', 'power', '#3A2130')
          }
          .width('100%')
        }
        .layoutWeight(1)
      }
      .width('100%')
      .alignItems(VerticalAlign.Center)

      if (this.showUrlBar) {
        Row({ space: 8 }) {
          TextInput({ text: this.urlInput, placeholder: '输入要在 Pico 浏览器打开的 URL' })
            .layoutWeight(1)
            .height(38)
            .fontSize(13)
            .fontColor('#FFFFFF')
            .placeholderColor('#6E7C99')
            .backgroundColor('#101728')
            .borderRadius(10)
            .onChange((val: string) => {
              this.urlInput = val;
            })

          Button('打开')
            .fontSize(13)
            .fontColor('#FFFFFF')
            .backgroundColor('#3B6EFF')
            .borderRadius(10)
            .height(38)
            .onClick(() => {
              if (this.urlInput.trim().length > 0) {
                this.onOpenUrl(this.urlInput.trim());
                this.showUrlBar = false;
              }
            })
        }
        .width('100%')
      }
    }
    .width('100%')
    .padding({ left: 12, right: 12, top: 8, bottom: 12 })
    .backgroundColor('#0B101D')
  }
}
