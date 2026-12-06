import { http } from '@kit.NetworkKit';
import { ControlPayload, ControlResult, EyeMode, PicoStatus, StreamQuality } from '../model/PicoTypes';

export class PicoControlClient {
  private baseUrl: string = '';

  setEndpoint(host: string, port: number): void {
    this.baseUrl = `http://${host}:${port}`;
  }

  getWsUrl(): string {
    if (!this.baseUrl) {
      return '';
    }
    return this.baseUrl.replace(/^http/, 'ws') + '/ws/stream';
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  async fetchStatus(): Promise<PicoStatus | null> {
    if (!this.baseUrl) {
      return null;
    }
    const req = http.createHttp();
    try {
      const res = await req.request(`${this.baseUrl}/api/status`, {
        method: http.RequestMethod.GET,
        connectTimeout: 2500,
        readTimeout: 2500,
        expectDataType: http.HttpDataType.STRING
      });
      if (res.responseCode === 200 && typeof res.result === 'string') {
        return JSON.parse(res.result) as PicoStatus;
      }
      return null;
    } catch {
      return null;
    } finally {
      req.destroy();
    }
  }

  async sendControl(payload: ControlPayload): Promise<ControlResult> {
    if (!this.baseUrl) {
      return { ok: false, error: 'not_connected' };
    }
    const req = http.createHttp();
    try {
      const res = await req.request(`${this.baseUrl}/api/control`, {
        method: http.RequestMethod.POST,
        header: {
          'Content-Type': 'application/json'
        },
        extraData: JSON.stringify(payload),
        connectTimeout: 3000,
        readTimeout: 4000,
        expectDataType: http.HttpDataType.STRING
      });
      if (typeof res.result === 'string') {
        return JSON.parse(res.result) as ControlResult;
      }
      return { ok: res.responseCode === 200 };
    } catch {
      return { ok: false, error: 'network_error' };
    } finally {
      req.destroy();
    }
  }

  sendKey(key: string): Promise<ControlResult> {
    return this.sendControl({ action: 'key', key: key });
  }

  sendTap(nx: number, ny: number, eyeMode: EyeMode): Promise<ControlResult> {
    return this.sendControl({
      action: 'tap',
      nx: nx,
      ny: ny,
      eyeMode: eyeMode
    });
  }

  sendSwipe(
    nx1: number,
    ny1: number,
    nx2: number,
    ny2: number,
    durationMs: number,
    eyeMode: EyeMode
  ): Promise<ControlResult> {
    return this.sendControl({
      action: 'swipe',
      nx1: nx1,
      ny1: ny1,
      nx2: nx2,
      ny2: ny2,
      durationMs: durationMs,
      eyeMode: eyeMode
    });
  }

  setQuality(quality: StreamQuality): Promise<ControlResult> {
    return this.sendControl({ action: 'quality', quality: quality });
  }

  openUrl(url: string): Promise<ControlResult> {
    return this.sendControl({ action: 'openUrl', url: url });
  }

  restartStream(): Promise<ControlResult> {
    return this.sendControl({ action: 'restart' });
  }
}
