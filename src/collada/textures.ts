// Texture images of COLLADA files. In the editor plugin the page cannot fetch from the host
// that serves the document's folder: WebView2 lets only workers reach it (the page's own
// requests end in ERR_NAME_NOT_RESOLVED), so the COLLADA files are read in workers. Images
// take the same way here: a small worker fetches the bytes, the page shows them from a
// blob: URL. Without workers (tests) the images load as usual.
import * as THREE from 'three';

const WORKER = `onmessage = async e => {
  const { id, url } = e.data;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.status + ' ' + url);
    const buffer = await r.arrayBuffer();
    postMessage({ id, buffer, type: r.headers.get('content-type') || '' }, [buffer]);
  } catch (err) {
    postMessage({ id, error: String(err && err.message || err) });
  }
};`;

type Reply = { id: number; buffer?: ArrayBuffer; type?: string; error?: string };
let worker: Worker | null = null;
let next = 0;
const waiting = new Map<number, (reply: Reply) => void>();

function fetchInWorker(url: string): Promise<Blob> {
  if (!worker) {
    worker = new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })));
    worker.onmessage = (e: MessageEvent<Reply>) => {
      const done = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      done?.(e.data);
    };
  }
  const id = next++;
  return new Promise((resolve, reject) => {
    waiting.set(id, r => (r.error !== undefined ? reject(new Error(r.error)) : resolve(new Blob([r.buffer!], { type: r.type }))));
    worker!.postMessage({ id, url });
  });
}

/** Whether images are fetched in a worker (not in tests: no Worker or no blob: URLs there). */
const inWorker = () => typeof Worker === 'function' && typeof URL.createObjectURL === 'function' && typeof process === 'undefined';

/** THREE.TextureLoader that fetches the image in a worker; see the top of this file. */
export class WorkerTextureLoader extends THREE.TextureLoader {
  override load(url: string, onLoad?: (texture: THREE.Texture<HTMLImageElement>) => void, onProgress?: (event: ProgressEvent) => void, onError?: (err: unknown) => void): THREE.Texture<HTMLImageElement> {
    if (!inWorker()) return super.load(url, onLoad, onProgress, onError);
    const texture = new THREE.Texture<HTMLImageElement>();
    const full = this.manager.resolveURL(new URL(this.path + url, location.href).href);
    this.manager.itemStart(full);
    const fail = (err: unknown) => {
      onError?.(err);
      this.manager.itemError(full);
      this.manager.itemEnd(full);
    };
    fetchInWorker(full).then(blob => {
      const objectUrl = URL.createObjectURL(blob);
      new THREE.ImageLoader().load(objectUrl, image => {
        URL.revokeObjectURL(objectUrl);
        texture.image = image;
        texture.needsUpdate = true;
        onLoad?.(texture);
        this.manager.itemEnd(full);
      }, undefined, err => {
        URL.revokeObjectURL(objectUrl);
        fail(err);
      });
    }, fail);
    return texture;
  }
}
