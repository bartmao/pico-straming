export type EyeMode = 'left' | 'right' | 'both';

export type StreamQuality = 'smooth' | 'standard' | 'hd';

export interface DiscoveredBridge {
  service: string;
  version: number;
  host: string;
  httpPort: number;
  deviceName: string;
  picoSerial: string;
  online: boolean;
  resolution: string;
}

export interface PicoStatus {
  online: boolean;
  serial: string;
  model: string;
  physicalWidth: number;
  physicalHeight: number;
  foreground: string;
  awake: boolean;
  host: string;
  httpPort: number;
  quality: StreamQuality;
  viewers: number;
  fps: number;
  streaming: boolean;
}

export interface ControlPayload {
  action: string;
  key?: string;
  nx?: number;
  ny?: number;
  nx1?: number;
  ny1?: number;
  nx2?: number;
  ny2?: number;
  durationMs?: number;
  eyeMode?: EyeMode;
  text?: string;
  url?: string;
  quality?: StreamQuality;
}

export interface ControlResult {
  ok: boolean;
  error?: string;
}
