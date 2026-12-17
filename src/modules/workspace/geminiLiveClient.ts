import { GoogleGenAI, Modality, type LiveServerMessage, type Session } from '@google/genai';

export interface GeminiLiveSessionCallbacks {
  onStatus: (state: 'connecting' | 'listening' | 'speaking' | 'closed') => void;
  onInputTranscript: (text: string) => void;
  onOutputTranscript: (text: string) => void;
  onAudioLevel: (level: number) => void;
  onError: (message: string) => void;
}

function downsampleTo16kPcm(input: Float32Array, sourceRate: number): Int16Array {
  const targetRate = 16000;
  if (sourceRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = sourceRate / targetRate;
  const newLength = Math.round(input.length / ratio);
  const result = new Int16Array(newLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < result.length) {
    const nextOffsetBuffer = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer && i < input.length; i += 1) {
      accum += input[i];
      count += 1;
    }
    const avg = count > 0 ? accum / count : 0;
    const s = Math.max(-1, Math.min(1, avg));
    result[offsetResult] = s < 0 ? s * 0x8000 : s * 0x7fff;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }
  return result;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToInt16Array(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Int16Array(bytes.buffer);
}

/**
 * Bidirectional browser WebSocket voice session against Gemini Live API
 * authenticated cleanly via a short-lived server ephemeral token.
 */
export class GeminiLiveVoiceSession {
  private session: Session | null = null;
  private micStream: MediaStream | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private nextPlayTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private mutedOutput = false;
  private micPaused = false;
  private callbacks: GeminiLiveSessionCallbacks;

  constructor(callbacks: GeminiLiveSessionCallbacks) {
    this.callbacks = callbacks;
  }

  setMutedOutput(muted: boolean): void {
    this.mutedOutput = muted;
    if (muted) {
      this.stopPlaybackQueue();
    }
  }

  setMicPaused(paused: boolean): void {
    this.micPaused = paused;
    if (paused && this.session) {
      try {
        this.session.sendRealtimeInput({ audioStreamEnd: true });
      } catch {
        // Ignore if closing
      }
    }
  }

  sendText(text: string): void {
    const clean = text.trim();
    if (!clean || !this.session) return;
    this.session.sendRealtimeInput({ text: clean });
  }

  private stopPlaybackQueue(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
    }
    this.activeSources.clear();
    if (this.outputCtx) {
      this.nextPlayTime = this.outputCtx.currentTime;
    }
  }

  private playPcm24k(base64Pcm: string): void {
    if (this.mutedOutput || !this.outputCtx) return;
    const pcm16 = base64ToInt16Array(base64Pcm);
    if (pcm16.length === 0) return;

    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i += 1) {
      float32[i] = pcm16[i] / 0x8000;
    }

    const buffer = this.outputCtx.createBuffer(1, float32.length, 24000);
    buffer.copyToChannel(float32, 0);

    const src = this.outputCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.outputCtx.destination);

    const startAt = Math.max(this.outputCtx.currentTime + 0.02, this.nextPlayTime);
    this.nextPlayTime = startAt + buffer.duration;
    this.activeSources.add(src);
    this.callbacks.onStatus('speaking');

    src.onended = () => {
      this.activeSources.delete(src);
      if (this.activeSources.size === 0 && this.session) {
        this.callbacks.onStatus(this.micPaused ? 'closed' : 'listening');
      }
    };
    src.start(startAt);
  }

  async connect(ephemeralToken: string, model: string): Promise<void> {
    this.callbacks.onStatus('connecting');

    const OutputAudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.outputCtx = new OutputAudioCtx({ sampleRate: 24000 });
    this.nextPlayTime = this.outputCtx.currentTime;

    const ai = new GoogleGenAI({
      apiKey: ephemeralToken,
      httpOptions: { apiVersion: 'v1beta' },
    });

    this.session = await ai.live.connect({
      model,
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
      callbacks: {
        onopen: () => {
          this.callbacks.onStatus('listening');
        },
        onmessage: (msg: LiveServerMessage) => {
          const content = msg.serverContent;
          if (!content) return;
          if (content.interrupted) {
            this.stopPlaybackQueue();
          }
          if (content.inputTranscription?.text) {
            this.callbacks.onInputTranscript(content.inputTranscription.text);
          }
          if (content.outputTranscription?.text) {
            this.callbacks.onOutputTranscript(content.outputTranscription.text);
          }
          if (content.modelTurn?.parts) {
            for (const part of content.modelTurn.parts) {
              if (part.inlineData?.data) {
                this.playPcm24k(part.inlineData.data);
              }
            }
          }
        },
        onerror: (ev: ErrorEvent) => {
          this.callbacks.onError(ev?.message || 'Gemini Live WebSocket connection error.');
        },
        onclose: () => {
          this.callbacks.onStatus('closed');
        },
      },
    });

    await this.startMicrophoneStream();
  }

  private async startMicrophoneStream(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Browser microphone access is unavailable.');
    }
    this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.inputCtx = new AudioCtx();
    const source = this.inputCtx.createMediaStreamSource(this.micStream);
    this.processor = this.inputCtx.createScriptProcessor(4096, 1, 1);

    this.processor.onaudioprocess = (event) => {
      if (this.micPaused || !this.session) return;
      const samples = event.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < samples.length; i += 4) {
        sumSq += samples[i] * samples[i];
      }
      const rms = Math.sqrt(sumSq / Math.max(1, samples.length / 4));
      this.callbacks.onAudioLevel(Math.min(1, rms * 5));

      const pcm16 = downsampleTo16kPcm(samples, this.inputCtx?.sampleRate || 48000);
      const encoded = bytesToBase64(new Uint8Array(pcm16.buffer));
      this.session.sendRealtimeInput({
        audio: { data: encoded, mimeType: 'audio/pcm;rate=16000' },
      });
    };

    source.connect(this.processor);
    this.processor.connect(this.inputCtx.destination);
  }

  close(): void {
    this.stopPlaybackQueue();
    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
    if (this.inputCtx) {
      void this.inputCtx.close().catch(() => {});
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close().catch(() => {});
      this.outputCtx = null;
    }
    if (this.session) {
      try {
        this.session.close();
      } catch {
        // Already closed
      }
      this.session = null;
    }
    this.callbacks.onStatus('closed');
  }
}
