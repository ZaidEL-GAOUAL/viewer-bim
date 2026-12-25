import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { Sha256, sha256Of } from '../src/data/sha256.ts';

test('l’empreinte est celle de la norme, quelle que soit la taille et le découpage', async () => {
  const text = new Uint8Array(10_000).map((_, i) => (i * 31 + (i >> 3)) & 255);
  for (const size of [0, 1, 55, 56, 63, 64, 65, 119, 120, 1000, 10_000]) {
    const data = text.subarray(0, size);
    const expected = createHash('sha256').update(data).digest('hex');
    assert.equal(new Sha256().update(data).hex(), expected, `${size} octets d’un coup`);
    const split = new Sha256();
    for (let i = 0; i < size; i += 7) split.update(data.subarray(i, Math.min(size, i + 7)));
    assert.equal(split.hex(), expected, `${size} octets par morceaux de 7`);
    assert.equal(await sha256Of(new Blob([data.slice()]), undefined, 1000), expected);
  }
});
