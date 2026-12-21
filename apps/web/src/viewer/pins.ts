import { Vector3, type Object3D } from 'three';
import type { Pin } from '../api/types';

type V3 = [number, number, number];

/** Build a pin in the local space of `node` from a world-space hit and a node-local face normal. */
export function worldToPin(node: Object3D, worldPoint: Vector3, localNormal: Vector3): Pin {
  node.updateWorldMatrix(true, false);
  const p = node.worldToLocal(worldPoint.clone());
  return { nodeName: node.name, point: p.toArray() as V3, normal: localNormal.clone().normalize().toArray() as V3 };
}

/** World-space point and normal of a pin, at the node's current transform (rotated, exploded, ...). */
export function pinToWorld(node: Object3D, pin: Pin): { point: Vector3; normal: Vector3 } {
  node.updateWorldMatrix(true, false);
  const point = node.localToWorld(new Vector3(...pin.point));
  const normal = new Vector3(...pin.normal).transformDirection(node.matrixWorld);
  return { point, normal };
}

/** Name of a node, falling back to an index path from the root (`#0/2/1`) for unnamed nodes. */
export function nodeKey(root: Object3D, node: Object3D): string {
  if (node.name) return node.name;
  const path: number[] = [];
  for (let n: Object3D | null = node; n && n !== root; n = n.parent) path.unshift(n.parent ? n.parent.children.indexOf(n) : 0);
  return `#${path.join('/')}`;
}

export function findNode(root: Object3D, key: string): Object3D | undefined {
  if (!key.startsWith('#')) return root.getObjectByName(key);
  let n: Object3D | undefined = root;
  for (const i of key.slice(1).split('/')) n = n?.children[Number(i)];
  return n;
}
