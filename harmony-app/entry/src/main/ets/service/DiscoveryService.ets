import { socket } from '@kit.NetworkKit';
import { util } from '@kit.ArkTS';
import { preferences } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { DiscoveredBridge } from '../model/PicoTypes';

const DISCOVERY_PORT = 8098;
const PREFS_NAME = 'pico_stream_prefs';
const KEY_LAST_HOST = 'last_bridge_host';
const KEY_LAST_PORT = 'last_bridge_port';

export class DiscoveryService {
  private udp: socket.UDPSocket | null = null;
  private probeTimer: number = -1;
  private decoder: util.TextDecoder = util.TextDecoder.create('utf-8');
  private running: boolean = false;

  getSavedBridge(context: common.UIAbilityContext): DiscoveredBridge | null {
    try {
      const prefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
      const host = prefs.getSync(KEY_LAST_HOST, '') as string;
      const port = prefs.getSync(KEY_LAST_PORT, 8099) as number;
      if (!host) {
        return null;
      }
      return {
        service: 'pico-stream-bridge',
        version: 1,
        host: host,
        httpPort: port,
        deviceName: 'PICO 4',
        picoSerial: '',
        online: false,
        resolution: '4320x2160'
      };
    } catch {
      return null;
    }
  }

  saveBridge(context: common.UIAbilityContext, host: string, httpPort: number): void {
    try {
      const prefs = preferences.getPreferencesSync(context, { name: PREFS_NAME });
      prefs.putSync(KEY_LAST_HOST, host);
      prefs.putSync(KEY_LAST_PORT, httpPort);
      prefs.flush();
    } catch {
      // Ignore storage failures
    }
  }

  async start(onFound: (bridge: DiscoveredBridge) => void): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;

    try {
      const udp = socket.constructUDPSocketInstance();
      this.udp = udp;

      await udp.bind({
        address: '0.0.0.0',
        port: DISCOVERY_PORT,
        family: 1
      });
      await udp.setExtraOptions({ broadcast: true });

      udp.on('message', (info: socket.SocketMessageInfo) => {
        try {
          const text = this.decoder.decodeToString(new Uint8Array(info.message));
          const parsed = JSON.parse(text) as DiscoveredBridge;
          if (parsed && parsed.service === 'pico-stream-bridge' && parsed.host && parsed.httpPort) {
            onFound(parsed);
          }
        } catch {
          // Ignore non-bridge UDP packets
        }
      });

      const sendProbe = () => {
        if (!this.udp || !this.running) {
          return;
        }
        this.udp.send({
          data: 'PICO_STREAM_DISCOVER',
          address: {
            address: '255.255.255.255',
            port: DISCOVERY_PORT,
            family: 1
          }
        }).catch(() => {});
      };

      sendProbe();
      this.probeTimer = setInterval(sendProbe, 1800);
    } catch {
      this.running = false;
    }
  }

  stop(): void {
    this.running = false;
    if (this.probeTimer !== -1) {
      clearInterval(this.probeTimer);
      this.probeTimer = -1;
    }
    if (this.udp) {
      this.udp.off('message');
      this.udp.close().catch(() => {});
      this.udp = null;
    }
  }
}
