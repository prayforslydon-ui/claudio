// Auto-vérification des conversions audio (sans framework de test) : `node` sur la version transpilée.
import { downsample, floatToInt16, int16ToBase64 } from "./audio";

function eq(a: unknown, b: unknown, what: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} : ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}

export function checkAudio(): void {
  eq(downsample(new Float32Array(48000).fill(0.5), 48000, 16000).length, 16000, "48 kHz → 16 kHz");
  eq(Array.from(downsample(new Float32Array([0, 1, 2, 3, 4, 5]), 48000, 16000)), [1, 4], "moyenne par fenêtre");
  eq(Array.from(downsample(new Float32Array([0.25, -0.5]), 16000, 16000)), [0.25, -0.5], "même fréquence");
  eq(Array.from(floatToInt16(new Float32Array([1, -1, 0, 2]))), [32767, -32768, 0, 32767], "écrêtage Int16");
  eq(int16ToBase64(new Int16Array([-32768, 32767])), "AID/fw==", "base64 little-endian");
}
