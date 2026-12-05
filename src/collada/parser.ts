// three.js' COLLADA parser, told where the number lists are: preprocess.ts replaced them
// with tokens pointing into a list of typed arrays. The parser reads the token as a
// one-element list (cheap) and the real array is put in its place.

import { ColladaParser } from 'three/addons/loaders/collada/ColladaParser.js';
import { ColladaComposer } from 'three/addons/loaders/collada/ColladaComposer.js';
import { ARRAY_TOKEN, type NumberArray } from './preprocess';

const childrenNamed = (el: Element, name: string) => Array.from(el.children).filter(c => c.localName === name);

export class ArrayColladaParser extends ColladaParser {
  constructor(private readonly arrays: NumberArray[]) {
    super();
  }

  private lookup(el: Element | undefined): NumberArray | undefined {
    const m = el ? ARRAY_TOKEN.exec(el.textContent ?? '') : null;
    return m ? this.arrays[+m[1]] : undefined;
  }

  override parseSource(xml: Element) {
    const data = super.parseSource(xml);
    const array = this.lookup(childrenNamed(xml, 'float_array')[0]);
    if (array) data.array = array;
    return data;
  }

  override parseGeometryPrimitive(xml: Element) {
    const primitive = super.parseGeometryPrimitive(xml);
    const ps = childrenNamed(xml, 'p');
    const p = this.lookup(ps[ps.length - 1]);
    if (p) primitive.p = p;
    const vcount = this.lookup(childrenNamed(xml, 'vcount')[0]);
    if (vcount) primitive.vcount = vcount;
    if (primitive.type === 'polygons') primitive.vcount = [primitive.p.length / primitive.stride];
    return primitive;
  }

  /** COLLADA 1.5 writes the file name in <init_from><ref>; 1.4 writes it in <init_from>. */
  override parseImage(xml: Element) {
    super.parseImage(xml);
    const id = xml.getAttribute('id');
    const image = id ? (this.library.images as Record<string, { init_from: string }>)[id] : undefined;
    const ref = childrenNamed(childrenNamed(xml, 'init_from')[0] ?? xml, 'ref')[0];
    if (image) image.init_from = (ref ?? childrenNamed(xml, 'init_from')[0])?.textContent?.trim() ?? image.init_from;
  }

  /**
   * COLLADA 1.5 has no <surface>: a sampler names its image with <instance_image>. three.js
   * looks the image up through a surface, so one is made for it.
   */
  override parseEffectNewparam(xml: Element, data: { surfaces: Record<string, unknown>; samplers: Record<string, { source?: string }> }) {
    super.parseEffectNewparam(xml, data);
    const sid = xml.getAttribute('sid');
    const sampler = childrenNamed(xml, 'sampler2D')[0];
    const image = sampler && childrenNamed(sampler, 'instance_image')[0];
    if (!sid || !image || data.samplers[sid]?.source) return;
    const surface = `${sid}__instance_image`;
    data.surfaces[surface] = { init_from: (image.getAttribute('url') ?? '').replace(/^#/, '') };
    data.samplers[sid] = { source: surface };
  }
}

/**
 * three.js' composer, keeping geometries that are already built (in a worker): compose()
 * builds every geometry of the library again without looking at an existing build.
 */
export class PrebuiltColladaComposer extends ColladaComposer {
  override buildGeometry(data: { build?: unknown }) {
    return data.build ?? super.buildGeometry(data);
  }
}
