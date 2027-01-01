/** World-space lower support from actual transformed body + foot mesh vertices.
 * No fixed foot-Y offset: current limb rotation/scale, tilt, squash and yaw are included.
 * A foot may lift; the lowest genuine support remains at the intended plane.
 */
export function supportY(creature) {
  if (!creature) return NaN;
  let y = Infinity;
  const meshes = [...creature.bodyMeshes, ...creature.limbs.filter(l => l.role === 'foot').map(l => l.mesh)];
  for (const m of meshes) {
    m.updateWorldMatrix(true, false);
    const p = m.geometry.attributes.position;
    const e = m.matrixWorld.elements;
    for (let i=0; i<p.count; i++) {
      const v = p.getX(i)*e[1]+p.getY(i)*e[5]+p.getZ(i)*e[9]+e[13];
      if (v < y) y = v;
    }
  }
  return y;
}
export function placeOnGround(root, creature, planeY, clearance=0.002) {
  const low = supportY(creature);
  if (!Number.isFinite(low)) return 0;
  const shift = planeY + clearance - low;
  root.position.y += shift;
  root.updateWorldMatrix(true, true);
  return shift;
}
