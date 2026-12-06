import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

export const ADB_BIN = process.env.ADB || path.join(os.homedir(), '.local/platform-tools/adb');
export const DEFAULT_SERIAL = process.env.PICO_SERIAL || '192.168.31.240:5555';
export const PICO_BROWSER = process.env.PICO_BROWSER || 'com.pico.browser';
export const PICO_SCRIPT =
  process.env.PICO_SCRIPT ||
  '/Users/bartmao/projects/dev-hub-data/skills/pico-webxr-dev/scripts/pico.sh';

export const KEY_MAP = {
  home: 3,
  back: 4,
  dpad_up: 19,
  dpad_down: 20,
  dpad_left: 21,
  dpad_right: 22,
  dpad_center: 23,
  enter: 66,
  menu: 82,
  vol_up: 24,
  vol_down: 25,
  power: 26,
  wakeup: 224,
};

export const QUALITY_PRESETS = {
  smooth: { label: '流畅', width: 800, height: 400, bitrate: 1_200_000 },
  standard: { label: '标清', width: 1280, height: 640, bitrate: 2_500_000 },
  hd: { label: '高清', width: 1920, height: 960, bitrate: 5_000_000 },
};

export class PicoAdb {
  constructor(serial = DEFAULT_SERIAL) {
    this.preferredSerial = serial;
    this.activeSerial = serial;
    this.physicalWidth = 4320;
    this.physicalHeight = 2160;
    this.model = 'PICO 4 (A8110)';
  }

  async _adb(args, timeout = 5000) {
    const { stdout } = await execFileAsync(ADB_BIN, args, { timeout });
    return stdout.trim();
  }

  async _adbSerial(args, timeout = 5000) {
    return this._adb(['-s', this.activeSerial, ...args], timeout);
  }

  async resolveSerial() {
    try {
      const out = await this._adb(['devices', '-l'], 4000);
      const lines = out.split('\n').slice(1).filter((l) => l.includes('device '));
      const exact = lines.find((l) => l.startsWith(`${this.preferredSerial} `));
      if (exact) {
        this.activeSerial = this.preferredSerial;
        return true;
      }
      const picoUsb = lines.find((l) => /PICO|A8110|Phoenix/i.test(l));
      if (picoUsb) {
        this.activeSerial = picoUsb.split(/\s+/)[0];
        return true;
      }
      // Try wireless reconnect when offline
      if (this.preferredSerial.includes(':')) {
        await this._adb(['connect', this.preferredSerial], 4000).catch(() => {});
        const state = await this._adb(['-s', this.preferredSerial, 'get-state'], 3000).catch(() => '');
        if (state === 'device') {
          this.activeSerial = this.preferredSerial;
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  async getStatus() {
    const online = await this.resolveSerial();
    if (!online) {
      return {
        online: false,
        serial: this.activeSerial,
        model: this.model,
        physicalWidth: this.physicalWidth,
        physicalHeight: this.physicalHeight,
        foreground: '',
        awake: false,
      };
    }

    const [wmOut, modelOut, powerOut, actOut] = await Promise.all([
      this._adbSerial(['shell', 'wm size']).catch(() => ''),
      this._adbSerial(['shell', 'getprop ro.product.model']).catch(() => ''),
      this._adbSerial(['shell', 'dumpsys power | grep -m1 mWakefulness']).catch(() => ''),
      this._adbSerial(['shell', 'dumpsys activity activities | grep -m1 -E "topResumedActivity|mResumedActivity"']).catch(() => ''),
    ]);

    const sizeMatch = wmOut.match(/(\d+)x(\d+)/);
    if (sizeMatch) {
      this.physicalWidth = Number(sizeMatch[1]);
      this.physicalHeight = Number(sizeMatch[2]);
    }
    if (modelOut) {
      this.model = `PICO (${modelOut})`;
    }

    return {
      online: true,
      serial: this.activeSerial,
      model: this.model,
      physicalWidth: this.physicalWidth,
      physicalHeight: this.physicalHeight,
      foreground: actOut.trim(),
      awake: /Awake/i.test(powerOut),
    };
  }

  async ensureReverse(remotePort = 18099, localPort = 8099) {
    const online = await this.resolveSerial();
    if (!online) return false;
    try {
      const list = await this._adbSerial(['reverse', '--list'], 3000);
      if (!list.includes(`tcp:${remotePort}`)) {
        await this._adbSerial(['reverse', `tcp:${remotePort}`, `tcp:${localPort}`], 3000);
      }
      return true;
    } catch {
      return false;
    }
  }

  spawnScreenRecord(presetKey = 'standard') {
    const preset = QUALITY_PRESETS[presetKey] || QUALITY_PRESETS.standard;
    const cmd = `screenrecord --size ${preset.width}x${preset.height} --bit-rate ${preset.bitrate} --output-format=h264 --time-limit 180 -`;
    const child = spawn(ADB_BIN, ['-s', this.activeSerial, 'exec-out', cmd], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { child, preset };
  }

  _mapNormalizedToPhysical(nx, ny, eyeMode = 'left') {
    const clamp = (v) => Math.max(0, Math.min(1, Number(v) || 0));
    const cx = clamp(nx);
    const cy = clamp(ny);
    const halfW = this.physicalWidth / 2;

    let px;
    if (eyeMode === 'left') {
      px = Math.round(cx * halfW);
    } else if (eyeMode === 'right') {
      px = Math.round(halfW + cx * halfW);
    } else {
      px = Math.round(cx * this.physicalWidth);
    }
    const py = Math.round(cy * this.physicalHeight);
    return { x: px, y: py };
  }

  async sendKey(keyName) {
    const code = typeof keyName === 'number' ? keyName : KEY_MAP[String(keyName).toLowerCase()];
    if (!code) throw new Error(`Unsupported key: ${keyName}`);
    await this._adbSerial(['shell', 'input', 'keyevent', String(code)]);
    return { ok: true, key: keyName, code };
  }

  async tap(nx, ny, eyeMode = 'left') {
    const { x, y } = this._mapNormalizedToPhysical(nx, ny, eyeMode);
    await this._adbSerial(['shell', 'input', 'tap', String(x), String(y)]);
    return { ok: true, x, y };
  }

  async swipe(nx1, ny1, nx2, ny2, durationMs = 220, eyeMode = 'left') {
    const p1 = this._mapNormalizedToPhysical(nx1, ny1, eyeMode);
    const p2 = this._mapNormalizedToPhysical(nx2, ny2, eyeMode);
    const dur = Math.max(80, Math.min(1500, Math.round(Number(durationMs) || 220)));
    await this._adbSerial([
      'shell',
      'input',
      'swipe',
      String(p1.x),
      String(p1.y),
      String(p2.x),
      String(p2.y),
      String(dur),
    ]);
    return { ok: true, from: p1, to: p2, durationMs: dur };
  }

  async inputText(text) {
    const safe = String(text || '').replace(/[^\x20-\x7e]/g, '').replace(/\s+/g, '%s');
    if (!safe) return { ok: false, error: 'empty_or_non_ascii' };
    await this._adbSerial(['shell', 'input', 'text', safe]);
    return { ok: true };
  }

  async openUrl(url) {
    const target = String(url || '').trim();
    if (!/^https?:\/\//i.test(target)) {
      throw new Error('URL must start with http:// or https://');
    }
    const out = await this._adbSerial([
      'shell',
      'am',
      'start',
      '-a',
      'android.intent.action.VIEW',
      '-d',
      `'${target}'`,
      PICO_BROWSER,
    ]).catch((e) => e.message);

    // Per pico-webxr-dev: fallback to CDP nav when system UI blocks am start
    if (String(out).includes('kept for the user')) {
      await execFileAsync(PICO_SCRIPT, ['cdp', 'nav', target], { timeout: 10000 });
      return { ok: true, method: 'cdp', url: target };
    }
    return { ok: true, method: 'am_start', url: target };
  }
}
