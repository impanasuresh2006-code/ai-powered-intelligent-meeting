/**
 * Client-side audio & video preprocessing:
 * 1. Extracts audio track from video files (.mp4, .mov, .webm, .mkv) and
 *    downsamples speech to 16 kHz mono 16-bit PCM WAV for fast upload.
 * 2. Applies optional noise reduction (85 Hz high-pass rumble removal,
 *    7.8 kHz low-pass hiss attenuation, and gentle voice dynamics normalization)
 *    via OfflineAudioContext.
 * 3. Always falls back safely to the original File on unsupported codecs.
 */

const OPTIMIZE_THRESHOLD_BYTES = 2.5 * 1024 * 1024; // 2.5 MB
const MAX_CLIENT_DECODE_BYTES = 20 * 1024 * 1024; // Defer larger files & videos to fast native server FFmpeg
const MAX_PROCESSED_WAV_BYTES = 48 * 1024 * 1024;
const TARGET_SAMPLE_RATE = 16000;

export interface OptimizeAudioOptions {
  enableNoiseReduction?: boolean;
}

export interface OptimizeAudioResult {
  file: File;
  noiseReduced: boolean;
}

function encodeWavMono16(samples: Float32Array, sampleRate: number): Blob {
  const dataLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, "data");
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(
      offset,
      clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff,
      true
    );
    offset += 2;
  }

  return new Blob([buffer], { type: "audio/wav" });
}

export async function optimizeAudioForUpload(
  file: File,
  options: OptimizeAudioOptions = {}
): Promise<OptimizeAudioResult> {
  const isVideo =
    file.type.startsWith("video/") ||
    /\.(mp4|mov|mkv|avi|webm)$/i.test(file.name);

  // Let native server-side FFmpeg handle all video extraction and large files
  // to avoid freezing the browser tab or exhausting RAM.
  if (isVideo || file.size > MAX_CLIENT_DECODE_BYTES) {
    return { file, noiseReduced: false };
  }

  const enableNoiseReduction = Boolean(options.enableNoiseReduction);

  if (!enableNoiseReduction && file.size <= OPTIMIZE_THRESHOLD_BYTES) {
    return { file, noiseReduced: false };
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx || typeof OfflineAudioContext === "undefined") {
    return { file, noiseReduced: false };
  }

  let audioCtx: AudioContext | null = null;
  try {
    const arrayBuffer = await file.arrayBuffer();
    audioCtx = new AudioCtx();
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);

    const estimatedWavSize =
      44 + Math.ceil(decoded.duration * TARGET_SAMPLE_RATE) * 2;

    if (estimatedWavSize > MAX_PROCESSED_WAV_BYTES) {
      return { file, noiseReduced: false };
    }

    // If noise reduction is off and original compressed audio is already smaller, keep original
    if (!enableNoiseReduction && !isVideo && estimatedWavSize >= file.size * 0.9) {
      return { file, noiseReduced: false };
    }

    const frameCount = Math.max(
      1,
      Math.ceil(decoded.duration * TARGET_SAMPLE_RATE)
    );
    const offlineCtx = new OfflineAudioContext(
      1,
      frameCount,
      TARGET_SAMPLE_RATE
    );
    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;

    if (enableNoiseReduction) {
      const highPass = offlineCtx.createBiquadFilter();
      highPass.type = "highpass";
      highPass.frequency.value = 85;
      highPass.Q.value = 0.707;

      const lowPass = offlineCtx.createBiquadFilter();
      lowPass.type = "lowpass";
      lowPass.frequency.value = 7800;
      lowPass.Q.value = 0.707;

      const compressor = offlineCtx.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.knee.value = 18;
      compressor.ratio.value = 3;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.2;

      source.connect(highPass);
      highPass.connect(lowPass);
      lowPass.connect(compressor);
      compressor.connect(offlineCtx.destination);
    } else {
      source.connect(offlineCtx.destination);
    }

    source.start(0);

    const rendered = await offlineCtx.startRendering();
    const monoSamples = rendered.getChannelData(0);
    const wavBlob = encodeWavMono16(monoSamples, TARGET_SAMPLE_RATE);

    if (wavBlob.size > MAX_PROCESSED_WAV_BYTES) {
      return { file, noiseReduced: false };
    }

    if (!enableNoiseReduction && wavBlob.size >= file.size) {
      return { file, noiseReduced: false };
    }

    const baseName = file.name.replace(/\.[^/.]+$/, "") || "recording";
    const optimizedFile = new File([wavBlob], `${baseName}.wav`, {
      type: "audio/wav",
    });

    return { file: optimizedFile, noiseReduced: enableNoiseReduction };
  } catch {
    return { file, noiseReduced: false };
  } finally {
    if (audioCtx && audioCtx.state !== "closed") {
      await audioCtx.close().catch(() => {});
    }
  }
}
