// Empreinte SHA-256 calculée au fil de la lecture (FIPS 180-4). Celle du navigateur (`crypto.subtle`) veut le fichier entier en
// mémoire et une page servie en https : pour un IFC de plusieurs centaines de Mo, l'empreinte est donc calculée ici, par morceaux.
// Elle identifie le fichier contrôlé dans le rapport ; ce n'est pas une signature.

const K = new Uint32Array(64);
const START = new Uint32Array(8);
{
  // Les constantes de la norme : les 32 premiers bits des parties décimales des racines carrées et cubiques des nombres premiers.
  const fraction = (value: number) => Math.floor((value - Math.floor(value)) * 2 ** 32);
  let count = 0;
  for (let n = 2; count < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (!prime) continue;
    if (count < 8) START[count] = fraction(Math.sqrt(n));
    K[count++] = fraction(Math.cbrt(n));
  }
}

export class Sha256 {
  private readonly state = START.slice();
  private readonly words = new Int32Array(64);
  private readonly tail = new Uint8Array(64);
  private tailLength = 0;
  private length = 0;

  update(data: Uint8Array): this {
    this.length += data.length;
    let p = 0;
    if (this.tailLength > 0) {
      const taken = Math.min(64 - this.tailLength, data.length);
      this.tail.set(data.subarray(0, taken), this.tailLength);
      this.tailLength += taken;
      p = taken;
      if (this.tailLength < 64) return this;
      this.block(this.tail, 0);
      this.tailLength = 0;
    }
    for (; p + 64 <= data.length; p += 64) this.block(data, p);
    this.tail.set(data.subarray(p));
    this.tailLength = data.length - p;
    return this;
  }

  /** L'empreinte en 64 caractères ; à n'appeler qu'une fois, à la fin. */
  hex(): string {
    const bits = this.length * 8;
    const end = new Uint8Array(this.tailLength < 56 ? 64 : 128);
    end.set(this.tail.subarray(0, this.tailLength));
    end[this.tailLength] = 0x80;
    const view = new DataView(end.buffer);
    view.setUint32(end.length - 8, Math.floor(bits / 2 ** 32));
    view.setUint32(end.length - 4, bits >>> 0);
    for (let p = 0; p < end.length; p += 64) this.block(end, p);
    return Array.from(this.state, (word) => word.toString(16).padStart(8, '0')).join('');
  }

  private block(data: Uint8Array, offset: number): void {
    const { state, words: w } = this;
    for (let i = 0, p = offset; i < 16; i++, p += 4) w[i] = (data[p] << 24) | (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = state[0] | 0, b = state[1] | 0, c = state[2] | 0, d = state[3] | 0, e = state[4] | 0, f = state[5] | 0, g = state[6] | 0, h = state[7] | 0;
    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + s1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0;
      d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    state[0] += a; state[1] += b; state[2] += c; state[3] += d; state[4] += e; state[5] += f; state[6] += g; state[7] += h;
  }
}

/** L'empreinte d'un fichier, lu par morceaux. `onProgress` reçoit la part lue (0 à 1). */
export async function sha256Of(file: Blob, onProgress?: (progress: number) => void, chunk = 1 << 22): Promise<string> {
  const hash = new Sha256();
  for (let start = 0; start < file.size; start += chunk) {
    hash.update(new Uint8Array(await file.slice(start, start + chunk).arrayBuffer()));
    onProgress?.(Math.min(1, (start + chunk) / file.size));
  }
  return hash.hex();
}
