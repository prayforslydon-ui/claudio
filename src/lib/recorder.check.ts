// Auto-vérification de la file d'envoi (sans framework de test) : `node` sur la version transpilée.
import { createUploadQueue, type ChunkStore } from "./recorder";

function memStore(): ChunkStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    put: async (id, seq, pcm) => void map.set(`${id}:${seq}`, pcm),
    del: async (id, seq) => void map.delete(`${id}:${seq}`),
    list: async (id) =>
      [...map.entries()].filter(([k]) => k.startsWith(id + ":")).map(([k, pcm]) => ({ seq: Number(k.split(":")[1]), pcm })),
  };
}

export async function checkQueue(): Promise<void> {
  const store = memStore();
  const calls: number[] = [];
  const texts: string[] = [];
  let failOnce = true;
  const q = await createUploadQueue("r", store, async (seq) => {
    calls.push(seq);
    if (failOnce) {
      failOnce = false;
      throw new Error("PC injoignable");
    }
    return { text: `t${seq}`, behind: 0 };
  }, { onText: (t) => texts.push(t), retryMs: 5 });
  await q.push(0, "a");
  await q.push(1, "b");
  await q.flush();
  if (JSON.stringify(calls) !== "[0,0,1]") throw new Error(`ordre des envois : ${JSON.stringify(calls)}`);
  if (JSON.stringify(texts) !== '["t0","t1"]') throw new Error(`textes : ${JSON.stringify(texts)}`);
  if (store.map.size !== 0) throw new Error("blocs acquittés non supprimés");
  if (q.pending !== 0) throw new Error("pending ≠ 0");

  // Reprise : des blocs restés dans le stockage (appli rechargée) repartent dans l'ordre.
  const store2 = memStore();
  await store2.put("s", 1, "y");
  await store2.put("s", 0, "x");
  const got: number[] = [];
  const q2 = await createUploadQueue("s", store2, async (seq) => (got.push(seq), { text: "", behind: 0 }), { onText: () => {}, retryMs: 5 });
  await q2.flush();
  if (JSON.stringify(got) !== "[0,1]") throw new Error(`reprise : ${JSON.stringify(got)}`);
}
