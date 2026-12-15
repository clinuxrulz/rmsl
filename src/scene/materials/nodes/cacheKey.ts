import type { BaseNode, FnDefinition, ShaderType } from "../../../core";
import type { MaterialProgram } from "../NodeMaterial";

/**
 * A key for the shader a `MaterialProgram` compiles to, from its shape alone.
 *
 * Two materials that build the same graph — the same node kinds, operands,
 * constants and names, and the same ordered uniforms, attributes, varyings and
 * samplers — give the same key, so a renderer can compile one program and draw
 * both with it. Values are not part of the key: a material colour is a uniform,
 * so two `MeshStandardMaterial`s of different colours still share their
 * program, as three.js shares one.
 *
 * A node's generated `id` is left out, since it only numbers the node within
 * the process. A uniform's `slot` name stays, because both shaders declare it
 * and the renderer uploads its value under it. An attribute's or varying's
 * generated slot does not: the renderer binds such a node by its binding name,
 * which stays, so two builds of one graph that number their inputs differently
 * still share. Names given to `uniformRaw`/`attributeRaw`/`varyingRaw` reach
 * the key through those binding names.
 *
 * `extra` distinguishes what a graph does not carry but the compiled artifact
 * does, such as the GLSL precision.
 */
export function materialProgramKey(program: MaterialProgram, extra = ""): string {
  const index = new Map<BaseNode<ShaderType>, number>();
  const entries: string[] = [];

  const walk = (node: BaseNode<ShaderType>): number => {
    const seen = index.get(node);
    if (seen !== undefined) return seen;
    const id = entries.length;
    index.set(node, id);
    // Reserve the slot before walking children, so a graph that reaches this
    // node again (a shared subgraph, or a function body) names it, not a copy.
    entries.push("");

    const params = node.params?.map(walk) ?? [];
    let value: string;
    switch (node.type) {
      case "uniform":
      case "uniformArray": {
        const named = node.value as {
          slot: string;
          shaderType: string;
          precision?: string;
          length?: number;
        };
        value = `${named.slot},${named.shaderType},${named.precision ?? ""},${named.length ?? ""}`;
        break;
      }
      case "attribute":
      case "varying": {
        // The shader is shared by the name the renderer binds under, which is
        // the binding's, not this node's. `attribute()` and `varying()` number
        // their nodes per build, so two builds of one graph name the same
        // input differently; only the binding name is part of the contract.
        const named = node.value as { shaderType: string };
        value = named.shaderType;
        break;
      }
      case "var": {
        const variable = node.value as { varName: string; varType: string; parameter?: boolean };
        value = `${variable.varName},${variable.varType},${variable.parameter ? 1 : 0}`;
        break;
      }
      case "call": {
        const call = node.value as FnDefinition;
        const inputs = call.inputs.map((input) => `${input.name}:${input.type}`).join(",");
        value = `${call.name ?? ""},${call.type},${inputs},${walk(call.body)}`;
        break;
      }
      case "storage": {
        // The buffer itself is not part of the shader: only its slot, type and
        // access are declared. Its contents are uploaded, not compiled in.
        const stored = node.value as { slot: string; shaderType: string; access: string };
        value = `${stored.slot},${stored.shaderType},${stored.access}`;
        break;
      }
      default:
        value = encode(node.value);
    }

    entries[id] = `${node._t},${node.type},${value},${params.join(",")}`;
    return id;
  };

  const roots = `${walk(program.vertexRoot)},${walk(program.fragmentRoot)}`;
  // The ordered lists decide the declarations' and bindings' order, which a
  // shared GL program's locations and a shared WGSL uniform struct depend on.
  const uniforms = program.uniforms.map((binding) => `${binding.name},${binding.node._t},${binding.scope}`).join(";");
  const attributes = program.attributes
    .map((binding) => `${binding.name},${binding.node._t},${binding.stepMode}`)
    .join(";");
  const varyings = program.varyings.map((binding) => `${binding.name},${binding.node._t}`).join(";");
  const samplers = program.samplers.map((binding) => `${binding.name},${binding.node.name},${binding.type}`).join(";");

  return `${extra}|${roots}|${uniforms}|${attributes}|${varyings}|${samplers}|${entries.join(";")}`;
}

/**
 * A stable spelling of a node's literal value. Numbers JSON cannot hold keep a
 * spelling of their own, and object keys are sorted, so two values that differ
 * only in insertion order give the same key.
 */
function encode(value: unknown): string {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : `${value}`;
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  if (value === null || value === undefined) return "";
  if (Array.isArray(value)) return `[${value.map(encode).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${key}:${encode(record[key])}`)
      .join(",")}}`;
  }
  return String(value);
}
