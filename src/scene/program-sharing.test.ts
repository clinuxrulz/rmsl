import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vec4 } from "../rmsl";
import { AmbientLight, Mesh, MeshBasicMaterial, PlaneGeometry, Scene, WebGPURenderer } from "./index";
import { camera, stubDevice, stubWebGl } from "../canon/scene-stubs";

beforeEach(() => {
  vi.stubGlobal("navigator", { gpu: { getPreferredCanvasFormat: () => "bgra8unorm" } });
  vi.stubGlobal("GPUBufferUsage", { UNIFORM: 1, COPY_DST: 2, VERTEX: 4, INDEX: 8 });
  vi.stubGlobal("GPUTextureUsage", { TEXTURE_BINDING: 1, COPY_DST: 2, RENDER_ATTACHMENT: 4 });
  vi.stubGlobal("GPUShaderStage", { VERTEX: 1, FRAGMENT: 2 });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A scene of one plane per material, so every material of `materials` draws once. */
function meshScene(...materials: MeshBasicMaterial[]): Scene {
  const scene = new Scene();
  for (const material of materials) scene.add(new Mesh(new PlaneGeometry(), material));
  return scene;
}

const names = (calls: { name: string; args: any[] }[], name: string) => calls.filter((call) => call.name === name);

describe("materials of one graph share a program", () => {
  /**
   * Two materials of one graph share a program, since nothing in the graph
   * names the material: the colour is a uniform, which the program reads.
   *
   * @canon spec-a-program-is-compiled-once-per-signature
   */
  it("compiles one program for two materials whose graphs agree on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const red = new MeshBasicMaterial({ color: 0xff0000 });
    const green = new MeshBasicMaterial({ color: 0x00ff00 });
    renderer.render(meshScene(red, green), camera());

    expect(names(calls, "createProgram")).toHaveLength(1);
    expect(names(calls, "linkProgram")).toHaveLength(1);
    // Both programs use one vertex and one fragment stage, each compiled once.
    expect(names(calls, "shaderSource")).toHaveLength(2);
  });

  /**
   * A second frame of the same materials compiles nothing again.
   *
   * @canon spec-a-program-is-compiled-once-per-signature
   */
  it("keeps the shared program across frames on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const scene = meshScene(new MeshBasicMaterial(), new MeshBasicMaterial());
    renderer.render(scene, camera());
    const compiled = names(calls, "linkProgram").length;
    renderer.render(scene, camera());
    expect(names(calls, "linkProgram")).toHaveLength(compiled);
  });

  /**
   * A graph that differs compiles its own program, and a stage the two do not
   * share is compiled for each.
   *
   * @canon spec-a-program-is-compiled-once-per-signature
   */
  it("compiles a program of its own for a material whose graph differs on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const plain = new MeshBasicMaterial();
    const painted = new MeshBasicMaterial();
    painted.fragmentNode = () => vec4(1, 0, 0, 1);
    renderer.render(meshScene(plain, painted), camera());

    expect(names(calls, "createProgram")).toHaveLength(2);
    // Neither stage is shared: the built-in fragment reads the uv varying, so
    // its vertex stage writes one that the painted material's does not.
    expect(names(calls, "shaderSource")).toHaveLength(4);
  });

  /**
   * @canon spec-a-program-is-compiled-once-per-signature
   */
  it("shares one pipeline and one pair of modules across materials on WebGPU", () => {
    const { device, canvas, modules, pipelines } = stubDevice();
    const renderer = new WebGPURenderer(canvas, device as any);
    renderer.render(meshScene(new MeshBasicMaterial({ color: 0xff0000 }), new MeshBasicMaterial()), camera());

    expect(modules).toHaveLength(2);
    expect(pipelines).toHaveLength(1);
  });

  /**
   * @canon spec-a-program-is-compiled-once-per-signature
   */
  it("compiles modules of its own for a graph that differs on WebGPU", () => {
    const { device, canvas, modules } = stubDevice();
    const renderer = new WebGPURenderer(canvas, device as any);
    const painted = new MeshBasicMaterial();
    painted.fragmentNode = () => vec4(1, 0, 0, 1);
    renderer.render(meshScene(new MeshBasicMaterial(), painted), camera());

    // Two vertex modules and two fragment ones: neither stage is shared.
    expect(modules).toHaveLength(4);
  });
});

describe("a material's uniforms upload once for each material of a frame", () => {
  /**
   * A material uniform reads the material, not the mesh, so it uploads once
   * however many meshes draw with it. Object uniforms upload for each draw.
   *
   * @canon spec-a-material-uniform-uploads-once-for-each-material-of-a-frame
   */
  it("uploads the material's colour once and each mesh's model matrix per draw on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const material = new MeshBasicMaterial();
    const scene = meshScene(material, material);
    renderer.render(scene, camera());

    const colours = names(calls, "uniform3f").filter((call) => call.args[0].name === "materialColor");
    const models = names(calls, "uniformMatrix4fv").filter((call) => call.args[0].name === "modelMatrix");
    expect(colours).toHaveLength(1);
    expect(models).toHaveLength(2);
  });

  /**
   * A program already bound stays bound while the frames' draws are grouped by
   * material, so two meshes of one material bind it once.
   *
   * @canon spec-a-program-is-compiled-once-per-signature
   */
  it("binds a program once for two draws of one material on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const material = new MeshBasicMaterial();
    const scene = meshScene(material, material);
    renderer.render(scene, camera());
    expect(names(calls, "useProgram")).toHaveLength(1);
  });
});

describe("a material frees the programs every renderer holds for it", () => {
  /**
   * @canon spec-a-disposed-resource-is-freed-by-every-renderer-holding-it
   */
  it("deletes a program on dispose and compiles it again on the next draw on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const material = new MeshBasicMaterial();
    const scene = meshScene(material);
    renderer.render(scene, camera());
    expect(names(calls, "createProgram")).toHaveLength(1);

    material.dispose();
    expect(names(calls, "deleteProgram")).toHaveLength(1);

    renderer.render(scene, camera());
    expect(names(calls, "createProgram")).toHaveLength(2);
  });

  /**
   * A program two materials share outlives the first of them: only the last
   * one's dispose deletes it.
   *
   * @canon spec-a-disposed-resource-is-freed-by-every-renderer-holding-it
   */
  it("keeps a shared program until the last material holding it is disposed on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const first = new MeshBasicMaterial();
    const second = new MeshBasicMaterial();
    const scene = meshScene(first, second);
    renderer.render(scene, camera());
    expect(names(calls, "createProgram")).toHaveLength(1);

    first.dispose();
    expect(names(calls, "deleteProgram")).toHaveLength(0);

    second.dispose();
    expect(names(calls, "deleteProgram")).toHaveLength(1);

    // Both materials still build a program when drawn again.
    renderer.render(scene, camera());
    expect(names(calls, "createProgram")).toHaveLength(2);
  });

  /**
   * A material that rebuilds its program lets go of the one it had, and the
   * last material holding that one deletes it.
   *
   * @canon spec-a-disposed-resource-is-freed-by-every-renderer-holding-it
   */
  it("releases a program a rebuilt material no longer uses on WebGL", () => {
    const { renderer, calls } = stubWebGl();
    const changed = new MeshBasicMaterial();
    const stable = new MeshBasicMaterial();
    const scene = meshScene(changed, stable);
    renderer.render(scene, camera());

    changed.fragmentNode = () => vec4(1, 0, 0, 1);
    changed.needsUpdate = true;
    renderer.render(scene, camera());
    // The new graph compiles, and the old program stays for the stable material.
    expect(names(calls, "createProgram")).toHaveLength(2);
    expect(names(calls, "deleteProgram")).toHaveLength(0);

    stable.dispose();
    expect(names(calls, "deleteProgram")).toHaveLength(1);

    // The rebuilt material still holds its own program.
    changed.dispose();
    expect(names(calls, "deleteProgram")).toHaveLength(2);
  });

  /**
   * @canon spec-a-disposed-resource-is-freed-by-every-renderer-holding-it
   */
  it("drops a disposed material's compiled modules on WebGPU and builds them again on the next draw", () => {
    const { device, canvas, modules } = stubDevice();
    const renderer = new WebGPURenderer(canvas, device as any);
    const material = new MeshBasicMaterial();
    const scene = meshScene(material);
    renderer.render(scene, camera());
    expect(modules).toHaveLength(2);

    material.dispose();
    (renderer as any).ensurePipeline(material, scene, false, false);
    expect(modules).toHaveLength(4);
  });
});

describe("the frame's light set is read once", () => {
  /**
   * The light signature a material compiles against comes from the same walk
   * that collects the frame's meshes, not from a walk of its own per mesh.
   *
   * @canon spec-a-webgl-renderer-allocates-nothing-per-frame
   */
  it("walks the scene once for a lit frame on WebGL", () => {
    const { renderer } = stubWebGl();
    const scene = meshScene(new MeshBasicMaterial(), new MeshBasicMaterial());
    scene.add(new AmbientLight());
    const walk = vi.spyOn(scene, "traverseVisible");
    renderer.render(scene, camera());
    expect(walk).toHaveBeenCalledTimes(1);
  });
});
