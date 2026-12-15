import type { Material, MeshPhysicalMaterial } from "three";

/** Exact state comparison. This never changes or snaps the animation state. */
export class RenderState {
  private values: (number | string | undefined)[] = [];
  private cursor = 0;
  private changed = true;
  begin() { this.cursor = 0; }
  add(...values: (number | string | undefined)[]) {
    for (const value of values) {
      if (this.values[this.cursor] !== value) this.changed = true;
      this.values[this.cursor++] = value;
    }
  }
  floats(...values: (number | undefined)[]) {
    // Match GPU float uniforms. IDs and monotonically increasing versions use
    // add() so long-running wallpapers never lose counter precision.
    this.add(...values.map(value => value === undefined ? undefined : Math.fround(value)));
  }
  material(mat: Material & Partial<MeshPhysicalMaterial>) {
    // Three changes material.version during double-sided transmission.
    // Track only application inputs. The opening's shader-only light well
    // has no diffuse colour and animates only while caching is disabled.
    this.add(mat.uuid, mat.map?.uuid, mat.map?.version ?? 0, Number(!!mat.defines?.RHINE_RACK));
    this.floats(
      mat.opacity, mat.roughness, mat.metalness, mat.transmission, mat.thickness,
      mat.attenuationDistance, mat.clearcoat, mat.clearcoatRoughness,
      mat.color?.r, mat.color?.g, mat.color?.b,
      mat.attenuationColor?.r, mat.attenuationColor?.g, mat.attenuationColor?.b);
  }
  end() {
    const changed = this.changed || this.values.length !== this.cursor;
    this.values.length = this.cursor;
    this.changed = false;
    return changed;
  }
  invalidate() { this.changed = true; }
}
