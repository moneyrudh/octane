// Turns a model that was built from a program into something Three.js can draw.

import { BufferAttribute, BufferGeometry, Mesh, MeshStandardMaterial, type Object3D } from "three";
import type { Solid } from "../model/solid";
import { pushBack } from "./assets";

/** One material for every built model: the colors are in the mesh, face by face. Never dispose it. */
let shared: MeshStandardMaterial | undefined;

export function builtObject(solid: Solid): Object3D {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(solid.positions, 3));
  geometry.setAttribute("color", new BufferAttribute(solid.colors, 3));
  // Flat shading works the light out from each face, but outlines and picking still want normals.
  geometry.computeVertexNormals();
  if (!shared) {
    shared = new MeshStandardMaterial({ flatShading: true, vertexColors: true, roughness: 0.8, metalness: 0 });
    pushBack(shared);
  }
  const mesh = new Mesh(geometry, shared);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Frees what `builtObject` made, once nothing draws it any more. */
export function disposeBuilt(object: Object3D): void {
  (object as Mesh).geometry.dispose();
}
