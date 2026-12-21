import { Group, Mesh, BoxGeometry, Vector3, Euler } from 'three';
import { findNode, nodeKey, pinToWorld, worldToPin } from '../viewer/pins';

function makeScene() {
  const root = new Group();
  const parent = new Group();
  parent.position.set(10, 0, 0);
  parent.rotation.set(0, Math.PI / 2, 0);
  const node = new Mesh(new BoxGeometry(1, 1, 1));
  node.name = 'Bracket_Left';
  node.position.set(0, 2, 0);
  parent.add(node);
  root.add(parent);
  root.updateMatrixWorld(true);
  return { root, parent, node };
}

describe('pin local <-> world conversion', () => {
  it('round-trips a world hit through node-local space', () => {
    const { node } = makeScene();
    const world = new Vector3(10.5, 2.25, -0.5);
    const pin = worldToPin(node, world, new Vector3(0, 1, 0));
    const back = pinToWorld(node, pin);
    expect(back.point.distanceTo(world)).toBeLessThan(1e-9);
    expect(pin.nodeName).toBe('Bracket_Left');
  });

  it('keeps the pin attached after the node is exploded and rotated', () => {
    const { root, node } = makeScene();
    const pin = worldToPin(node, new Vector3(10, 2.5, 0), new Vector3(0, 1, 0));
    const before = pinToWorld(node, pin).point;
    node.position.add(new Vector3(0, 0, 3)); // exploded offset
    node.rotation.copy(new Euler(0, 0, Math.PI / 2));
    root.updateMatrixWorld(true);
    const after = pinToWorld(node, pin);
    const again = worldToPin(node, after.point, after.normal.clone().transformDirection(node.matrixWorld.clone().invert()));
    again.point.forEach((n, i) => expect(n).toBeCloseTo(pin.point[i], 9)); // node-local coordinates unchanged
    expect(after.point.distanceTo(before)).toBeGreaterThan(1); // but the world point followed the node
    // local +Y -> -X after the 90deg roll about Z, then the parent's 90deg yaw maps -X to +Z
    expect(after.normal.distanceTo(new Vector3(0, 0, 1))).toBeLessThan(1e-9);
  });

  it('finds nodes by name and by index-path fallback', () => {
    const { root, node } = makeScene();
    expect(findNode(root, 'Bracket_Left')).toBe(node);
    node.name = '';
    const key = nodeKey(root, node);
    expect(key).toBe('#0/0');
    expect(findNode(root, key)).toBe(node);
  });
});
