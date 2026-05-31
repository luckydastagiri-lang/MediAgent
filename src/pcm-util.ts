/**
 * Converts float audio samples into raw 16kHz signed 16-bit linear PCM base64 string.
 */
export function resampleAndConvertToPCM(
  inputBuffer: Float32Array,
  inputSampleRate: number,
  outputSampleRate = 16000
): string {
  const ratio = inputSampleRate / outputSampleRate;
  const newLength = Math.round(inputBuffer.length / ratio);
  const result = new Int16Array(newLength);
  
  let offsetResult = 0;
  let offsetInput = 0;

  while (offsetResult < result.length) {
    const nextOffsetInput = Math.round((offsetResult + 1) * ratio);
    let accum = 0;
    let count = 0;
    
    for (let i = offsetInput; i < nextOffsetInput && i < inputBuffer.length; i++) {
      accum += inputBuffer[i];
      count++;
    }
    
    const val = count > 0 ? accum / count : 0;
    // Scale to range of signed 16-bit integer [-32768, 32767]
    result[offsetResult] = Math.max(-1, Math.min(1, val)) * 32767;
    
    offsetResult++;
    offsetInput = nextOffsetInput;
  }

  // Convert raw 16-bit PCM array to base64 string
  const uint8View = new Uint8Array(result.buffer);
  let binary = '';
  // Chunk read to avoid stack overflows for large sizes
  const chunkSize = 65536;
  for (let i = 0; i < uint8View.length; i += chunkSize) {
    const limit = Math.min(i + chunkSize, uint8View.length);
    binary += String.fromCharCode.apply(null, uint8View.subarray(i, limit) as any);
  }
  return btoa(binary);
}

/**
 * Cleanly decodes base64 16-bit PCM and schedules on the provided AudioContext for zero-overlap gapless playback.
 */
export class GaplessPCMPlayer {
  private audioCtx: AudioContext;
  private nextStartTime: number = 0;
  private sampleRate: number;

  constructor(audioCtx: AudioContext, sampleRate = 24000) {
    this.audioCtx = audioCtx;
    this.sampleRate = sampleRate;
    this.nextStartTime = this.audioCtx.currentTime;
  }

  playChunk(base64PCM: string) {
    try {
      const binary = atob(base64PCM);
      const outputBuffer = new ArrayBuffer(binary.length);
      const view = new DataView(outputBuffer);
      for (let i = 0; i < binary.length; i++) {
        view.setUint8(i, binary.charCodeAt(i));
      }

      // Convert buffer into Int16 sample values
      const samples = new Int16Array(outputBuffer);
      const audioBuffer = this.audioCtx.createBuffer(1, samples.length, this.sampleRate);
      const channelData = audioBuffer.getChannelData(0);

      for (let i = 0; i < samples.length; i++) {
        channelData[i] = samples[i] / 32768; // Normalize [-1, 1]
      }

      const sourceNode = this.audioCtx.createBufferSource();
      sourceNode.buffer = audioBuffer;
      sourceNode.connect(this.audioCtx.destination);

      // Simple queue scheduling for gapless audio streams
      const playTime = Math.max(this.nextStartTime, this.audioCtx.currentTime);
      sourceNode.start(playTime);
      this.nextStartTime = playTime + audioBuffer.duration;
    } catch (err) {
      console.error('PCM playback error:', err);
    }
  }

  clearQueue() {
    this.nextStartTime = this.audioCtx.currentTime;
  }
}
